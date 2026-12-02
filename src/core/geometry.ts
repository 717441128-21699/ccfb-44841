// 旋转曲面求交与双界面折射视线追踪（CPU 参考实现）。
// 该文件的数学与 src/gl/shaders.ts 中的 GLSL 实现逐式对应，
// test/analytic-ref.ts 提供独立的解析参照解用于精度验收。
import type {
  BottleSpec,
  LineSegment,
  ProfileSegment,
  RayTrace,
  SphereSegment,
  Vec3,
  ViewCamera,
  ChartUV,
} from './types';
import { clamp, dot, normalize, refract, sub } from './vec';

export const EPS = 1e-7;

export interface SurfaceHit {
  t: number;
  point: Vec3;
  /** 几何法线（未定向），3D 单位向量 */
  normal: Vec3;
  segmentIndex: number;
  kind: ProfileSegment['kind'];
}

/** 光线与一段母线旋转面求交，返回最近的有效交点（t 最小） */
export function intersectSegment(
  ro: Vec3,
  rd: Vec3,
  seg: ProfileSegment,
  index: number,
): SurfaceHit | null {
  if (seg.kind === 'line') return intersectLine(ro, rd, seg, index);
  return intersectSphereArc(ro, rd, seg, index);
}

function intersectLine(ro: Vec3, rd: Vec3, seg: LineSegment, index: number): SurfaceHit | null {
  const { r0, y0, r1, y1 } = seg;
  const dy = y1 - y0;

  // 水平母线段（y 不变）→ 旋转为平面圆环/圆盘
  if (Math.abs(dy) < 1e-10) {
    if (Math.abs(rd[1]) < 1e-12) return null;
    const t = (y0 - ro[1]) / rd[1];
    if (t <= EPS) return null;
    const px = ro[0] + t * rd[0];
    const pz = ro[2] + t * rd[2];
    const r = Math.hypot(px, pz);
    const rLo = Math.min(r0, r1) - 1e-6;
    const rHi = Math.max(r0, r1) + 1e-6;
    if (r < rLo || r > rHi) return null;
    // 水平面法线 ±Y，朝向入射侧
    const n: Vec3 = rd[1] > 0 ? [0, -1, 0] : [0, 1, 0];
    return { t, point: [px, y0, pz], normal: n, segmentIndex: index, kind: 'line' };
  }

  // 一般直线母线：r = a*y + b
  const dr = r1 - r0;
  const a = dr / dy;
  const b = r0 - a * y0;

  // ρ(t)^2 = (a*y(t)+b)^2
  const oy = ro[1];
  const cy = a * oy + b; // a*oy+b
  const A = rd[0] * rd[0] + rd[2] * rd[2] - a * a * rd[1] * rd[1];
  const B = 2 * (ro[0] * rd[0] + ro[2] * rd[2] - a * rd[1] * cy);
  const C = ro[0] * ro[0] + ro[2] * ro[2] - cy * cy;

  const roots = quadraticRoots(A, B, C);
  let best: SurfaceHit | null = null;
  for (const t of roots) {
    if (!Number.isFinite(t) || t <= EPS) continue;
    const y = oy + t * rd[1];
    // 母线段参数 λ∈[0,1]
    const lambda = (y - y0) / dy;
    if (lambda < -1e-6 || lambda > 1 + 1e-6) continue;
    const lam = clamp(lambda, 0, 1);
    const rAt = r0 + dr * lam;
    const px = ro[0] + t * rd[0];
    const py = y;
    const pz = ro[2] + t * rd[2];
    const r = Math.hypot(px, pz);
    if (Math.abs(r - rAt) > 1e-4) continue;

    // 母线切向量 (dr,dy) 归一化，外法向（母线平面内）取 (dy,-dr)/L
    const L = Math.hypot(dr, dy);
    const nrMerid = dy / L; // 法向的 r 分量
    const nyMerid = -dr / L; // 法向的 y 分量
    // 3D 法向：径向分量沿交点方位角方向
    const theta = Math.atan2(px, pz); // P=(r sinθ, y, r cosθ)
    const n: Vec3 = normalize([
      nrMerid * Math.sin(theta),
      nyMerid,
      nrMerid * Math.cos(theta),
    ]);
    if (!best || t < best.t) {
      best = { t, point: [px, py, pz], normal: n, segmentIndex: index, kind: 'line' };
    }
  }
  return best;
}

function intersectSphereArc(
  ro: Vec3,
  rd: Vec3,
  seg: SphereSegment,
  index: number,
): SurfaceHit | null {
  const { yc, R, phiMin, phiMax } = seg;
  // 球心 C=(0,yc,0)
  const ox = ro[0], oy = ro[1] - yc, oz = ro[2];
  const A = dot(rd, rd);
  const B = 2 * (ox * rd[0] + oy * rd[1] + oz * rd[2]);
  const C = ox * ox + oy * oy + oz * oz - R * R;
  const roots = quadraticRoots(A, B, C);
  const pLo = Math.min(phiMin, phiMax);
  const pHi = Math.max(phiMin, phiMax);
  let best: SurfaceHit | null = null;
  for (const t of roots) {
    if (!Number.isFinite(t) || t <= EPS) continue;
    const px = ro[0] + t * rd[0];
    const py = ro[1] + t * rd[1];
    const pz = ro[2] + t * rd[2];
    const r = Math.hypot(px, pz);
    // φ = atan2(r, y-yc)，右半支 r≥0 → φ∈[0,π]
    const phi = Math.atan2(r, py - yc);
    if (phi < pLo - 1e-6 || phi > pHi + 1e-6) continue;
    const n: Vec3 = normalize([px, py - yc, pz]); // 球外法向
    if (!best || t < best.t) {
      best = { t, point: [px, py, pz], normal: n, segmentIndex: index, kind: 'sphere' };
    }
  }
  return best;
}

function quadraticRoots(A: number, B: number, C: number): number[] {
  if (Math.abs(A) < 1e-12) {
    if (Math.abs(B) < 1e-12) return [];
    return [-C / B];
  }
  const disc = B * B - 4 * A * C;
  if (disc < -1e-9) return [];
  const d = Math.sqrt(Math.max(0, disc));
  // 稳定形式
  const q = -0.5 * (B + (B >= 0 ? d : -d));
  const roots: number[] = [];
  if (Math.abs(q) > 1e-15) {
    roots.push(q / A);
    roots.push(C / q);
  } else {
    roots.push((-B + d) / (2 * A));
    roots.push((-B - d) / (2 * A));
  }
  return roots;
}

/** 与整组旋转面求交，返回最近命中 */
export function intersectProfile(ro: Vec3, rd: Vec3, segs: ProfileSegment[]): SurfaceHit | null {
  let best: SurfaceHit | null = null;
  for (let i = 0; i < segs.length; i++) {
    const h = intersectSegment(ro, rd, segs[i], i);
    if (h && (!best || h.t < best.t)) best = h;
  }
  return best;
}

/**
 * 标准正面相机下，由画稿归一化坐标 (nx, ny)（NDC，y 向上）生成视线。
 * 画稿为正方形，宽高比 1。
 */
export function cameraRay(cam: ViewCamera, nx: number, ny: number): { origin: Vec3; dir: Vec3 } {
  const f = cam.fovK;
  const dir = normalize([nx * f, ny * f, -1]);
  return { origin: cam.eye, dir };
}

/** 画稿像素中心 (px,py)（py 向下，第 0 行为顶）→ NDC */
export function artPixelToNdc(px: number, py: number, w: number, h: number): [number, number] {
  const nx = (2 * (px + 0.5)) / w - 1;
  const ny = 1 - (2 * (py + 0.5)) / h;
  return [nx, ny];
}

/**  bottle 局部坐标点 → 内壁图表 UV */
export function pointToChartUV(p: Vec3, spec: BottleSpec): ChartUV {
  const theta = Math.atan2(p[0], p[2]); // θ=0 → +Z 正面
  const u = 0.5 + theta / (2 * Math.PI);
  const span = spec.innerYMax - spec.innerYMin || 1;
  const cv = clamp((spec.innerYMax - p[1]) / span, 0, 1);
  return { u: clamp(u, 0, 1), cv, theta };
}

/** 由图表 UV 反推内壁上的三维点（用于 mask 区域重建与校验） */
export function chartUVToPoint(spec: BottleSpec, u: number, cv: number): Vec3 {
  const theta = (u - 0.5) * 2 * Math.PI;
  const y = spec.innerYMax - cv * (spec.innerYMax - spec.innerYMin);
  // 在内壁段中找到 y 对应的半径：遍历段求 y 处 r
  const r = radiusAtY(spec.inner, y);
  return [r * Math.sin(theta), y, r * Math.cos(theta)];
}

/** 求旋转母线列表在高度 y 处的半径（取最近段） */
export function radiusAtY(segs: ProfileSegment[], y: number): number {
  let bestR = 0;
  let bestDist = Infinity;
  for (const s of segs) {
    if (s.kind === 'line') {
      const yLo = Math.min(s.y0, s.y1) - 1e-6;
      const yHi = Math.max(s.y0, s.y1) + 1e-6;
      if (y >= yLo && y <= yHi) {
        const dy = s.y1 - s.y0;
        if (Math.abs(dy) < 1e-10) {
          return (s.r0 + s.r1) / 2;
        }
        const lam = clamp((y - s.y0) / dy, 0, 1);
        return s.r0 + (s.r1 - s.r0) * lam;
      }
    } else {
      const yAt = (phi: number) => s.yc + s.R * Math.cos(phi);
      const yA = yAt(s.phiMin), yB = yAt(s.phiMax);
      const yLo = Math.min(yA, yB) - 1e-6;
      const yHi = Math.max(yA, yB) + 1e-6;
      if (y >= yLo && y <= yHi) {
        const cosPhi = clamp((y - s.yc) / s.R, -1, 1);
        const phi = Math.acos(cosPhi); // φ∈[0,π] 右半支
        return s.R * Math.sin(phi);
      }
    }
    // 记录最近距离用于兜底
    const d = Math.min(Math.abs(y - (s.kind === 'line' ? s.y0 : s.yc - s.R)),
      Math.abs(y - (s.kind === 'line' ? s.y1 : s.yc + s.R)));
    if (d < bestDist) {
      bestDist = d;
      bestR = s.kind === 'line' ? (s.r0 + s.r1) / 2 : s.R;
    }
  }
  return bestR;
}

/**
 * 完整视线追踪：眼睛出发 → 外壁折射(空气→玻璃) → 玻璃内直线 →
 * 内壁交点 B → 内壁折射(玻璃→空腔空气) / 全反射判定。
 * @param rayOrigin 视线起点（相机眼睛，bottle 局部坐标）
 * @param rayDir 视线单位方向（bottle 局部坐标）
 * @param spec 瓶型
 */
export function traceViewRay(rayOrigin: Vec3, rayDir: Vec3, spec: BottleSpec): RayTrace {
  const empty: RayTrace = {
    hitOuter: false, hitInner: false, tir: false, tirAt: 'none',
    outerPoint: null, outerNormal: null, glassDir: null,
    innerPoint: null, innerNormal: null, innerAirDir: null,
    glassPath: 0, outerIncidence: 0, innerIncidence: 0,
  };

  const outerHit = intersectProfile(rayOrigin, rayDir, spec.outer);
  if (!outerHit) return empty;

  const A = outerHit.point;
  const nOuter = outerHit.normal;
  // 外壁：空气(1) → 玻璃(ior)，eta = n1/n2 = 1/ior
  const etaOuter = 1 / spec.ior;
  const dg = refract(rayDir, nOuter, etaOuter);
  const cosOuter = clamp(-dot(rayDir, orientNormal(rayDir, nOuter)), 0, 1);
  const outerIncidence = Math.acos(cosOuter);
  if (!dg) {
    return {
      ...empty, hitOuter: true, outerPoint: A, outerNormal: nOuter,
      tir: true, tirAt: 'outer', outerIncidence,
    };
  }

  // 玻璃内传播：从 A 沿 dg 出发，与内壁求交（加微小偏移避免数值自交）
  const glassOrigin: Vec3 = [A[0] + dg[0] * 1e-5, A[1] + dg[1] * 1e-5, A[2] + dg[2] * 1e-5];
  const innerHit = intersectProfile(glassOrigin, dg, spec.inner);
  if (!innerHit) {
    return {
      ...empty, hitOuter: true, outerPoint: A, outerNormal: nOuter,
      glassDir: dg, outerIncidence,
    };
  }

  const B = innerHit.point;
  const nInner = innerHit.normal;
  const glassPath = Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]);

  // 内壁：玻璃(ior) → 空气(1)，eta = ior
  const etaInner = spec.ior;
  const di = orientNormal(dg, nInner); // 朝向入射侧(玻璃侧)的法线
  const cosInner = clamp(-dot(dg, di), 0, 1);
  const innerIncidence = Math.acos(cosInner);
  const dAir = refract(dg, nInner, etaInner);

  if (!dAir) {
    // 全反射：看不到内壁画
    return {
      hitOuter: true, outerPoint: A, outerNormal: nOuter, glassDir: dg,
      hitInner: true, innerPoint: B, innerNormal: nInner, innerAirDir: null,
      tir: true, tirAt: 'inner', glassPath, outerIncidence, innerIncidence,
    };
  }

  return {
    hitOuter: true, outerPoint: A, outerNormal: nOuter, glassDir: dg,
    hitInner: true, innerPoint: B, innerNormal: nInner, innerAirDir: dAir,
    tir: false, tirAt: 'none', glassPath, outerIncidence, innerIncidence,
  };
}

/** 把法线定向为与入射方向相反（dot(I,N) < 0，即朝向光线来侧） */
export function orientNormal(I: Vec3, N: Vec3): Vec3 {
  return dot(I, N) > 0 ? [-N[0], -N[1], -N[2]] : N;
}

/** 旋转矩阵（与 GLSL 端约定一致）：M = Ry(yaw) * Rx(pitch)，局部→世界 */
export function bottleRotation(yaw: number, pitch: number): { m: number[]; inv: number[] } {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cx = Math.cos(pitch), sx = Math.sin(pitch);
  // Ry = [[cy,0,sy],[0,1,0],[-sy,0,cy]]
  // Rx = [[1,0,0],[0,cx,-sx],[0,sx,cx]]
  // M = Ry * Rx（列向量约定），按列主序展平为 mat3
  // M 行:
  // row0: [cy, sy*sx, sy*cx]
  // row1: [0,   cx,   -sx]
  // row2: [-sy, cy*sx, cy*cx]
  const mRow = [
    [cy, sy * sx, sy * cx],
    [0, cx, -sx],
    [-sy, cy * sx, cy * cx],
  ];
  // 列主序 mat3: m[col*3+row]
  const m = new Array<number>(9);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 3 + r] = mRow[r][c];
  // 旋转矩阵逆 = 转置
  const inv = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
  return { m, inv };
}

/** 用列主序 mat3 变换向量 */
export function applyMat3(m: number[], p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[3] * p[1] + m[6] * p[2],
    m[1] * p[0] + m[4] * p[1] + m[7] * p[2],
    m[2] * p[0] + m[5] * p[1] + m[8] * p[2],
  ];
}

/** 世界相机光线 → 瓶体局部光线（用于转瓶预览的 CPU 侧对照） */
export function worldRayToLocal(
  eyeWorld: Vec3,
  dirWorld: Vec3,
  yaw: number,
  pitch: number,
): { origin: Vec3; dir: Vec3 } {
  const { inv } = bottleRotation(yaw, pitch);
  return { origin: applyMat3(inv, eyeWorld), dir: normalize(applyMat3(inv, dirWorld)) };
}

export { sub };
