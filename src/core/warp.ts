// 内壁反画稿逆向映射（纯 CPU，可在 Web Worker 与 Node 测试中运行）。
//
// 思路：
// 1. 在“希望从正面看到的画稿”归一化坐标上建 G×G 前向网格，
//    每个网格角点生成一条标准相机视线，双界面折射追踪到内壁点 B，
//    得到该画稿坐标对应的内壁图表坐标 q=(u,cv) 与状态（有效/全反射/未命中）。
// 2. 把每个画稿网格单元拆成两个三角形，在“内壁图表空间”光栅化：
//    对每个图表像素中心做三角形包含测试与重心插值，反查出它对应的画稿坐标，
//    再双线性采样原画稿 —— 这是逆映射 gather，边缘拉伸区不会出现空洞。
// 3. 全反射网格三角形覆盖到的图表像素写入 MASK_TIR（并做小幅膨胀确保标全），
//    前向视野未覆盖的图表像素为 MASK_UNMAPPED，其余为 MASK_PAINT。
import type {
  BottleSpec,
  ReverseInput,
  ReverseResult,
  ReverseStats,
  RoundTripMetric,
  Vec3,
  ViewCamera,
} from './types';
import { MASK_PAINT, MASK_TIR, MASK_UNMAPPED } from './types';
import { artPixelToNdc, cameraRay, pointToChartUV, traceViewRay } from './geometry';
import { clamp } from './vec';

const STATUS_VALID = 0;
const STATUS_TIR = 1;
const STATUS_MISS = 2;

interface GridData {
  G: number;
  /** 节点数 (G+1)^2 */
  N: number;
  qu: Float32Array;
  qcv: Float32Array;
  status: Uint8Array;
}

function buildForwardGrid(input: ReverseInput, G: number): GridData {
  const { artWidth: AW, artHeight: AH, spec, camera: cam } = input;
  const aspect = AW / AH;
  const N = G + 1;
  const total = N * N;
  const qu = new Float32Array(total).fill(-1);
  const qcv = new Float32Array(total).fill(-1);
  const status = new Uint8Array(total);

  for (let j = 0; j < N; j++) {
    const b = j / G; // 画稿归一化行坐标（0 顶 → 1 底）
    const ny = 1 - 2 * b;
    for (let i = 0; i < N; i++) {
      const a = i / G;
      const nx = 2 * a - 1;
      const idx = j * N + i;
      const dir: Vec3 = normalizeDir([nx * cam.fovK * aspect, ny * cam.fovK, -1]);
      const tr = traceViewRay(cam.eye, dir, spec);
      if (!tr.hitOuter || !tr.hitInner || !tr.innerPoint) {
        status[idx] = STATUS_MISS;
        continue;
      }
      const q = pointToChartUV(tr.innerPoint, spec);
      qu[idx] = q.u;
      qcv[idx] = q.cv;
      status[idx] = tr.tir ? STATUS_TIR : STATUS_VALID;
    }
  }
  return { G, N, qu, qcv, status };
}

function normalizeDir(d: Vec3): Vec3 {
  const l = Math.hypot(d[0], d[1], d[2]) || 1;
  return [d[0] / l, d[1] / l, d[2] / l];
}

/** 双线性采样 RGBA 画稿（坐标为像素中心索引单位，px∈[0,AW-1]） */
function sampleArt(
  data: Uint8ClampedArray | Uint8Array,
  AW: number,
  AH: number,
  fx: number,
  fy: number,
  out: number[],
): void {
  const x = clamp(fx, 0, AW - 1);
  const y = clamp(fy, 0, AH - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, AW - 1), y1 = Math.min(y0 + 1, AH - 1);
  const tx = x - x0, ty = y - y0;
  const i00 = (y0 * AW + x0) * 4;
  const i10 = (y0 * AW + x1) * 4;
  const i01 = (y1 * AW + x0) * 4;
  const i11 = (y1 * AW + x1) * 4;
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty, w11 = tx * ty;
  for (let c = 0; c < 4; c++) {
    out[c] =
      data[i00 + c] * w00 + data[i10 + c] * w10 +
      data[i01 + c] * w01 + data[i11 + c] * w11;
  }
}

/** 三角形重心坐标（q 空间，顶点 q 坐标）；返回权重或 null（点在外） */
function barycentric(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
): [number, number, number] | null {
  const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
  if (Math.abs(denom) < 1e-15) return null;
  const w0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / denom;
  const w1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / denom;
  const w2 = 1 - w0 - w1;
  const eps = 1e-4;
  if (w0 < -eps || w1 < -eps || w2 < -eps) return null;
  return [w0, w1, w2];
}

export interface ReverseOutput {
  chart: Uint8ClampedArray;
  mask: Uint8Array;
  stats: ReverseStats;
}

/** 执行完整逆向映射（worker 与测试共用） */
export function runReverseMap(input: ReverseInput): ReverseOutput {
  const tStart = nowMs();
  const AW = input.artWidth, AH = input.artHeight;
  const CW = input.chartWidth, CH = input.chartHeight;
  const G = input.gridK ?? 640;
  const base = input.baseColor ?? [244, 240, 230];

  const grid = buildForwardGrid(input, G);
  const tGrid = nowMs();

  const chart = new Uint8ClampedArray(CW * CH * 4);
  const mask = new Uint8Array(CW * CH).fill(MASK_UNMAPPED);
  // 底色（瓷白胎）
  for (let p = 0; p < CW * CH; p++) {
    chart[p * 4] = base[0];
    chart[p * 4 + 1] = base[1];
    chart[p * 4 + 2] = base[2];
    chart[p * 4 + 3] = 255;
  }

  const N = grid.N;
  const { qu, qcv, status } = grid;
  const sample: number[] = [0, 0, 0, 255];

  // 每个图表像素由第一个覆盖它的三角形决定（网格在图表空间近似无缝平铺）；
  // 已定为 PAINT/TIR 的像素不再改写，TIR 优先保留（边界宁可多标）。
  const writePixel = (cx: number, cy: number, a: number, b: number, tirW: number) => {
    const idx = cy * CW + cx;
    const prev = mask[idx];
    if (prev === MASK_PAINT || prev === MASK_TIR) return;
    if (tirW >= 0.5) {
      mask[idx] = MASK_TIR;
      return;
    }
    mask[idx] = MASK_PAINT;
    // 画稿归一化坐标 → 像素中心索引坐标
    const fx = a * AW - 0.5;
    const fy = b * AH - 0.5;
    sampleArt(input.artData, AW, AH, fx, fy, sample);
    const o = idx * 4;
    chart[o] = sample[0];
    chart[o + 1] = sample[1];
    chart[o + 2] = sample[2];
    chart[o + 3] = 255;
  };

  // 遍历网格单元的两个三角形，在图表空间光栅化
  for (let j = 0; j < G; j++) {
    for (let i = 0; i < G; i++) {
      const i00 = j * N + i;
      const i10 = j * N + (i + 1);
      const i11 = (j + 1) * N + (i + 1);
      const i01 = (j + 1) * N + i;
      // 四个角都要有内壁交点
      if (qu[i00] < 0 || qu[i10] < 0 || qu[i11] < 0 || qu[i01] < 0) continue;

      // 画稿归一化角坐标
      const a0 = i / G, a1 = (i + 1) / G;
      const b0 = j / G, b1 = (j + 1) / G;

      rasterTriangle(
        CW, CH,
        qu[i00], qcv[i00], qu[i10], qcv[i10], qu[i11], qcv[i11],
        a0, b0, a1, b0, a1, b1,
        status[i00] === STATUS_TIR ? 1 : 0,
        status[i10] === STATUS_TIR ? 1 : 0,
        status[i11] === STATUS_TIR ? 1 : 0,
        writePixel,
      );
      rasterTriangle(
        CW, CH,
        qu[i00], qcv[i00], qu[i11], qcv[i11], qu[i01], qcv[i01],
        a0, b0, a1, b1, a0, b1,
        status[i00] === STATUS_TIR ? 1 : 0,
        status[i11] === STATUS_TIR ? 1 : 0,
        status[i01] === STATUS_TIR ? 1 : 0,
        writePixel,
      );
    }
  }

  // TIR 蒙版小幅膨胀（半径 3 图表像素，可分离最大值滤波两遍），确保边界标全
  dilateMask(mask, CW, CH, MASK_TIR, 3);

  const tWarp = nowMs();

  // 压缩率统计：沿画稿水平中线，比较 TIR 边界内侧（边缘）与中心的映射缩放
  const comp = computeCompression(grid, input.camera.fovK);

  const total = nowMs() - tStart;

  const nPaint = countMask(mask, MASK_PAINT);
  const nTir = countMask(mask, MASK_TIR);
  const nUnmapped = countMask(mask, MASK_UNMAPPED);

  const stats: ReverseStats = {
    totalMs: total,
    gridMs: tGrid - tStart,
    warpMs: tWarp - tGrid,
    chartWidth: CW,
    chartHeight: CH,
    mappedTexels: nPaint,
    tirTexels: nTir,
    unmappedTexels: nUnmapped,
    tirFraction: nTir / (CW * CH),
    mappedFraction: nPaint / (CW * CH),
    compressionRatio: comp.ratio,
    edgeScale: comp.edge,
    centerScale: comp.center,
  };

  // 可选正向往返校验（不计入 3 秒反推计时）
  const rtSize = input.roundtripSize ?? 0;
  if (rtSize > 0) {
    const tv0 = nowMs();
    stats.roundtrip = computeRoundTrip(input, chart, CW, CH, rtSize);
    stats.verifyMs = nowMs() - tv0;
  }

  return { chart, mask, stats };
}

type WriteFn = (cx: number, cy: number, a: number, b: number, tirW: number) => void;

function rasterTriangle(
  CW: number, CH: number,
  qax: number, qay: number, qbx: number, qby: number, qcx: number, qcy: number,
  aax: number, aay: number, abx: number, aby: number, acx: number, acy: number,
  tA: number, tB: number, tC: number,
  write: WriteFn,
): void {
  const uMin = Math.min(qax, qbx, qcx), uMax = Math.max(qax, qbx, qcx);
  const vMin = Math.min(qay, qby, qcy), vMax = Math.max(qay, qby, qcy);
  const cx0 = clamp(Math.floor(uMin * CW) - 1, 0, CW - 1);
  const cx1 = clamp(Math.ceil(uMax * CW) + 1, 0, CW - 1);
  const cy0 = clamp(Math.floor(vMin * CH) - 1, 0, CH - 1);
  const cy1 = clamp(Math.ceil(vMax * CH) + 1, 0, CH - 1);
  for (let cy = cy0; cy <= cy1; cy++) {
    const py = (cy + 0.5) / CH;
    for (let cx = cx0; cx <= cx1; cx++) {
      const px = (cx + 0.5) / CW;
      const w = barycentric(px, py, qax, qay, qbx, qby, qcx, qcy);
      if (!w) continue;
      const [w0, w1, w2] = w;
      const a = w0 * aax + w1 * abx + w2 * acx;
      const b = w0 * aay + w1 * aby + w2 * acy;
      const tirW = w0 * tA + w1 * tB + w2 * tC;
      write(cx, cy, a, b, tirW);
    }
  }
}

/** 可分离膨胀：把 value 标记向四周扩散 radius 像素（两遍一维最大） */
function dilateMask(mask: Uint8Array, W: number, H: number, value: number, radius: number): void {
  if (radius <= 0) return;
  const tmp = new Uint8Array(W * H);
  // 水平
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let m = 0;
      const lo = Math.max(0, x - radius), hi = Math.min(W - 1, x + radius);
      for (let k = lo; k <= hi; k++) if (mask[row + k] === value) { m = 1; break; }
      tmp[row + x] = m ? value : mask[row + x];
    }
  }
  // 垂直（写回 mask）
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      let m = false;
      const lo = Math.max(0, y - radius), hi = Math.min(H - 1, y + radius);
      for (let k = lo; k <= hi; k++) if (tmp[k * W + x] === value) { m = true; break; }
      if (m) mask[y * W + x] = value;
    }
  }
}

function countMask(mask: Uint8Array, value: number): number {
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] === value) n++;
  return n;
}

/** 画稿放置页引导蒙版：返回 W×H，0=瓶外未命中，1=可见内壁(有效映射)，2=全反射禁画带 */
export function computeViewMask(
  spec: BottleSpec,
  cam: ViewCamera,
  W: number,
  H: number,
): Uint8Array {
  const mask = new Uint8Array(W * H);
  const aspect = W / H;
  for (let py = 0; py < H; py++) {
    const b = (py + 0.5) / H;
    const ny = 1 - 2 * b;
    for (let px = 0; px < W; px++) {
      const a = (px + 0.5) / W;
      const nx = 2 * a - 1;
      const dir = normalizeDir([nx * cam.fovK * aspect, ny * cam.fovK, -1]);
      const tr = traceViewRay(cam.eye, dir, spec);
      if (!tr.hitOuter || !tr.hitInner || !tr.innerPoint) {
        mask[py * W + px] = 0;
      } else {
        mask[py * W + px] = tr.tir ? 2 : 1;
      }
    }
  }
  return mask;
}

/** 设计页用：只建前向网格，快速返回压缩率与网格上 TIR 占比 */
export interface DistortionMeasure {
  compressionRatio: number;
  centerScale: number;
  edgeScale: number;
  gridTirFraction: number;
  gridValidFraction: number;
}

export function measureDistortion(spec: BottleSpec, cam: ViewCamera, G = 160): DistortionMeasure {
  const dummy: ReverseInput = {
    artWidth: 1, artHeight: 1, artData: new Uint8Array(4),
    spec, camera: cam, chartWidth: 1, chartHeight: 1, gridK: G,
  };
  const grid = buildForwardGrid(dummy, G);
  const comp = computeCompression(grid, cam.fovK);
  let tir = 0, valid = 0;
  for (let i = 0; i < grid.status.length; i++) {
    if (grid.status[i] === STATUS_TIR) tir++;
    else if (grid.status[i] === STATUS_VALID) valid++;
  }
  const n = grid.status.length;
  return {
    compressionRatio: comp.ratio,
    centerScale: comp.center,
    edgeScale: comp.edge,
    gridTirFraction: tir / n,
    gridValidFraction: valid / n,
  };
}

/**
 * 沿水平中线统计前向映射的边缘/中心缩放比。
 * 用物理角坐标：视线角 α=atan(nx·fovK)，内壁方位角 θ=(u-0.5)·2π。
 * 压缩指数 = (dθ/dα)_边缘 / (dθ/dα)_中心，越大表示边缘画面被折射压缩越厉害
 * （反推图表在边缘需要放得更开）。边缘取 TIR 边界内侧最后一段有效节点。
 */
function computeCompression(
  grid: GridData,
  fovK: number,
): { ratio: number; center: number; edge: number } {
  const { G, N, qu, status } = grid;
  const jMid = Math.round(G / 2);
  interface RowPt { a: number; nx: number; theta: number; valid: boolean }
  const row: RowPt[] = [];
  for (let i = 0; i <= G; i++) {
    const idx = jMid * N + i;
    if (qu[idx] < 0) continue;
    const a = i / G;
    const nx = 2 * a - 1;
    row.push({
      a, nx,
      theta: (qu[idx] - 0.5) * 2 * Math.PI,
      valid: status[idx] === STATUS_VALID,
    });
  }
  if (row.length < 12) return { ratio: 1, center: 1, edge: 1 };

  // 中心窗口：nx≈0 附近 ±4 个网格间隔
  const centerPts = row.filter((p) => Math.abs(p.nx) <= 8 / G);
  const center = angularSlope(centerPts, fovK);

  // 左右两侧：从中心向外，取每侧最外的连续有效段末端 7 个点
  const right = row.filter((p) => p.nx > 0).sort((p, q) => p.nx - q.nx);
  const left = row.filter((p) => p.nx < 0).sort((p, q) => p.nx - q.nx);
  const edgeSide = (side: RowPt[]): number => {
    let lastValid = -1;
    for (let i = 0; i < side.length; i++) if (side[i].valid) lastValid = i;
    if (lastValid < 4) return NaN;
    const win = side.slice(Math.max(0, lastValid - 6), lastValid + 1).filter((p) => p.valid);
    return angularSlope(win, fovK);
  };
  const eR = edgeSide(right);
  const eL = edgeSide(left);
  const edges = [eR, eL].filter((x) => Number.isFinite(x) && x > 0);
  const edge = edges.length ? edges.reduce((s, x) => s + x, 0) / edges.length : center;
  const ratio = center > 1e-6 ? clamp(edge / center, 0.2, 40) : 1;
  return { ratio, center, edge };
}

/** 对中线点做 θ 对视线角 α 的线性拟合，返回 |dθ/dα| */
function angularSlope(pts: { nx: number; theta: number }[], fovK: number): number {
  if (pts.length < 2) return 1;
  // α = atan(nx*fovK)
  const xs = pts.map((p) => Math.atan(p.nx * fovK));
  const ys = pts.map((p) => p.theta);
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i]; }
  const den = n * sxx - sx * sx;
  if (Math.abs(den) < 1e-12) return 1;
  return Math.abs((n * sxy - sx * sy) / den);
}

/**
 * 正向往返校验：把反推图表通过同一套折射正向渲染 M×M 像素，
 * 与原画稿比较。返回平均每通道绝对差（0..255）与每像素 RGB 平均差。
 */
export function computeRoundTrip(
  input: ReverseInput,
  chart: Uint8ClampedArray,
  CW: number,
  CH: number,
  M: number,
): RoundTripMetric {
  const { spec, camera: cam, artWidth: AW, artHeight: AH, artData } = input;
  const aspect = AW / AH;
  let sumCh = 0, sumPix = 0, maxDiff = 0, n = 0;
  const artSample: number[] = [0, 0, 0];
  const chartSample: number[] = [0, 0, 0];

  for (let py = 0; py < M; py++) {
    const b = (py + 0.5) / M;
    const ny = 1 - 2 * b;
    for (let px = 0; px < M; px++) {
      const a = (px + 0.5) / M;
      const nx = 2 * a - 1;
      const dir = normalizeDir([nx * cam.fovK * aspect, ny * cam.fovK, -1]);
      const tr = traceViewRay(cam.eye, dir, spec);
      if (!tr.hitInner || tr.tir || !tr.innerPoint) continue;
      const q = pointToChartUV(tr.innerPoint, spec);
      // 采样反推图表（双线性）
      sampleChart(chart, CW, CH, q.u * CW - 0.5, q.cv * CH - 0.5, chartSample);
      // 采样原画稿（渲染像素对应画稿归一化坐标）
      sampleArtRGB(artData, AW, AH, a * AW - 0.5, b * AH - 0.5, artSample);
      let pixSum = 0;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(chartSample[c] - artSample[c]);
        sumCh += d; pixSum += d;
        if (d > maxDiff) maxDiff = d;
      }
      sumPix += pixSum / 3;
      n++;
    }
  }
  if (n === 0) return { width: M, height: M, comparedPixels: 0, meanAbsDiff: 999, maxAbsDiff: 999, meanPixelDiff: 999 };
  return {
    width: M,
    height: M,
    comparedPixels: n,
    meanAbsDiff: sumCh / (n * 3),
    maxAbsDiff: maxDiff,
    meanPixelDiff: sumPix / n,
  };
}

/** 把反推图表正向渲染为 M×M RGBA 图（反推页对照用；无效/ TIR 像素着色标记） */
export function forwardRenderImage(
  input: ReverseInput,
  chart: Uint8ClampedArray,
  CW: number,
  CH: number,
  M: number,
): Uint8ClampedArray {
  const { spec, camera: cam, artWidth: AW, artHeight: AH } = input;
  const aspect = AW / AH;
  const out = new Uint8ClampedArray(M * M * 4);
  const cs: number[] = [0, 0, 0];
  for (let py = 0; py < M; py++) {
    const b = (py + 0.5) / M;
    const ny = 1 - 2 * b;
    for (let px = 0; px < M; px++) {
      const a = (px + 0.5) / M;
      const nx = 2 * a - 1;
      const dir = normalizeDir([nx * cam.fovK * aspect, ny * cam.fovK, -1]);
      const tr = traceViewRay(cam.eye, dir, spec);
      const o = (py * M + px) * 4;
      if (!tr.hitInner || !tr.innerPoint) {
        out[o] = 226; out[o + 1] = 222; out[o + 2] = 212; out[o + 3] = 255;
        continue;
      }
      const q = pointToChartUV(tr.innerPoint, spec);
      sampleChart(chart, CW, CH, q.u * CW - 0.5, q.cv * CH - 0.5, cs);
      if (tr.tir) {
        out[o] = Math.min(255, cs[0] * 0.4 + 190);
        out[o + 1] = Math.min(255, cs[1] * 0.4 + 60);
        out[o + 2] = Math.min(255, cs[2] * 0.4 + 50);
      } else {
        out[o] = cs[0]; out[o + 1] = cs[1]; out[o + 2] = cs[2];
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

function sampleChart(
  chart: Uint8ClampedArray, CW: number, CH: number,
  fx: number, fy: number, out: number[],
): void {
  const x = clamp(fx, 0, CW - 1), y = clamp(fy, 0, CH - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, CW - 1), y1 = Math.min(y0 + 1, CH - 1);
  const tx = x - x0, ty = y - y0;
  const i00 = (y0 * CW + x0) * 4, i10 = (y0 * CW + x1) * 4;
  const i01 = (y1 * CW + x0) * 4, i11 = (y1 * CW + x1) * 4;
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  for (let c = 0; c < 3; c++) {
    out[c] = chart[i00 + c] * w00 + chart[i10 + c] * w10 +
      chart[i01 + c] * w01 + chart[i11 + c] * w11;
  }
}

function sampleArtRGB(
  data: Uint8ClampedArray | Uint8Array, AW: number, AH: number,
  fx: number, fy: number, out: number[],
): void {
  const tmp = [0, 0, 0, 255];
  sampleArt(data, AW, AH, fx, fy, tmp);
  out[0] = tmp[0]; out[1] = tmp[1]; out[2] = tmp[2];
}

/** 浏览器/测试用：把 RGBA 字节数组包装成 ImageData 风格对象（Worker 传输后用） */
export function makeImageDataLike(w: number, h: number, data: Uint8ClampedArray): ImageData {
  return new ImageData(data, w, h);
}

// 性能计时在 Worker 与 Node 均可用
function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

// 供 UI 复用的相机射线（保持与 geometry 中一致的入口）
export { artPixelToNdc, cameraRay };
