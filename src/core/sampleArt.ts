// 内置示例画稿：软件光栅化一幅传统山水内画风格的 2000×2000 画稿。
// 测试的往返一致性与应用默认画稿共用此生成器，保证验收数字对应真实画稿内容。
// 全部为宽笔触、软边缘的绘画内容（不是 1px 测试网格）。

type RGBA = [number, number, number, number];

class Painter {
  w: number; h: number;
  data: Uint8ClampedArray;
  constructor(w: number, h: number) {
    this.w = w; this.h = h;
    this.data = new Uint8ClampedArray(w * h * 4);
  }
  px(x: number, y: number, c: RGBA, alpha = 1): void {
    const xi = x | 0, yi = y | 0;
    if (xi < 0 || yi < 0 || xi >= this.w || yi >= this.h) return;
    const i = (yi * this.w + xi) * 4;
    const a = c[3] / 255 * alpha;
    const ia = 1 - a;
    this.data[i] = this.data[i] * ia + c[0] * a;
    this.data[i + 1] = this.data[i + 1] * ia + c[1] * a;
    this.data[i + 2] = this.data[i + 2] * ia + c[2] * a;
    this.data[i + 3] = 255;
  }
  /** 带 1px 抗锯齿的线段（圆头） */
  line(x0: number, y0: number, x1: number, y1: number, width: number, c: RGBA, alpha = 1): void {
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const r = width / 2;
    const minX = Math.floor(Math.min(x0, x1) - r - 1), maxX = Math.ceil(Math.max(x0, x1) + r + 1);
    const minY = Math.floor(Math.min(y0, y1) - r - 1), maxY = Math.ceil(Math.max(y0, y1) + r + 1);
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        // 点到线段距离
        const t = Math.max(0, Math.min(1, ((x - x0) * ux + (y - y0) * uy) / len));
        const cx = x0 + ux * len * t, cy = y0 + uy * len * t;
        const d = Math.hypot(x - cx, y - cy);
        const cov = Math.max(0, Math.min(1, r + 0.7 - d));
        if (cov > 0) this.px(x, y, c, alpha * cov);
      }
    }
  }
  /** 抗锯齿填充圆 */
  circle(cx: number, cy: number, r: number, c: RGBA, alpha = 1): void {
    for (let y = Math.floor(cy - r - 1); y <= Math.ceil(cy + r + 1); y++) {
      for (let x = Math.floor(cx - r - 1); x <= Math.ceil(cx + r + 1); x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const cov = Math.max(0, Math.min(1, r + 0.6 - d));
        if (cov > 0) this.px(x, y, c, alpha * cov);
      }
    }
  }
  /** 扫描线填充多边形（带边缘覆盖近似） */
  polygon(pts: [number, number][], c: RGBA, alpha = 1): void {
    let minY = Infinity, maxY = -Infinity;
    for (const p of pts) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
    for (let y = Math.floor(minY); y <= Math.ceil(maxY); y++) {
      const yc = y + 0.5;
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const [x0, y0] = pts[i];
        const [x1, y1] = pts[(i + 1) % pts.length];
        if ((y0 <= yc && y1 > yc) || (y1 <= yc && y0 > yc)) {
          xs.push(x0 + ((yc - y0) / (y1 - y0)) * (x1 - x0));
        }
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const x0 = Math.floor(xs[i]), x1 = Math.ceil(xs[i + 1]);
        for (let x = x0; x <= x1; x++) {
          const edgeL = Math.max(0, Math.min(1, x + 0.5 - xs[i] + 0.5));
          const edgeR = Math.max(0, Math.min(1, xs[i + 1] - (x + 0.5) + 0.5));
          this.px(x, y, c, alpha * Math.min(edgeL, edgeR));
        }
      }
    }
  }
  /** 垂直渐变背景 */
  vGradient(top: [number, number, number], bottom: [number, number, number]): void {
    for (let y = 0; y < this.h; y++) {
      const t = y / this.h;
      const r = top[0] + (bottom[0] - top[0]) * t;
      const g = top[1] + (bottom[1] - top[1]) * t;
      const b = top[2] + (bottom[2] - top[2]) * t;
      this.data.fill(255, y * this.w * 4 + 3, y * this.w * 4 + 4);
      for (let x = 0; x < this.w; x++) {
        const i = (y * this.w + x) * 4;
        // 轻微纸纹
        const n = (Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
        const grain = (n - Math.floor(n) - 0.5) * 7;
        this.data[i] = Math.max(0, Math.min(255, r + grain));
        this.data[i + 1] = Math.max(0, Math.min(255, g + grain));
        this.data[i + 2] = Math.max(0, Math.min(255, b + grain));
        this.data[i + 3] = 255;
      }
    }
  }
}

/** 生成默认山水内画稿（方形，默认 2000×2000） */
export function createSampleArtwork(size = 2000): Uint8ClampedArray {
  const p = new Painter(size, size);
  const S = size / 2000; // 以 2000 设计坐标缩放
  const X = (x: number) => x * S;
  const Y = (y: number) => y * S;
  const Wd = (w: number) => w * S;

  // 宣纸底
  p.vGradient([246, 238, 222], [232, 216, 188]);

  // 远山（三层，由远及近）
  p.polygon([
    [X(0), Y(980)], [X(260), Y(760)], [X(430), Y(880)], [X(640), Y(640)],
    [X(880), Y(860)], [X(1080), Y(700)], [X(1320), Y(900)], [X(1560), Y(720)],
    [X(1800), Y(880)], [X(2000), Y(800)], [X(2000), Y(1200)], [X(0), Y(1200)],
  ], [150, 168, 178, 255], 0.55);
  p.polygon([
    [X(0), Y(1120)], [X(300), Y(900)], [X(520), Y(1040)], [X(760), Y(820)],
    [X(980), Y(1020)], [X(1240), Y(860)], [X(1500), Y(1060)], [X(1760), Y(900)],
    [X(2000), Y(1040)], [X(2000), Y(1420)], [X(0), Y(1420)],
  ], [96, 128, 132, 255], 0.6);
  // 红日
  p.circle(X(1480), Y(560), Wd(120), [196, 62, 48, 255], 0.92);
  p.circle(X(1480), Y(560), Wd(150), [196, 62, 48, 255], 0.12);

  // 中景山体（墨绿）
  p.polygon([
    [X(0), Y(1380)], [X(220), Y(1180)], [X(420), Y(1300)], [X(620), Y(1080)],
    [X(860), Y(1280)], [X(1060), Y(1140)], [X(1300), Y(1320)], [X(1500), Y(1180)],
    [X(1720), Y(1340)], [X(2000), Y(1220)], [X(2000), Y(1600)], [X(0), Y(1600)],
  ], [64, 96, 78, 255], 0.85);

  // 水面留白与波纹（宽淡线）
  for (let i = 0; i < 14; i++) {
    const y = 1480 + i * 34;
    p.line(X(120 + (i % 3) * 60), Y(y), X(1880 - (i % 4) * 80), Y(y + (i % 2 ? 6 : -4)),
      Wd(5), [120, 140, 150, 255], 0.28);
  }
  // 一叶小舟
  p.polygon([
    [X(820), Y(1560)], [X(1180), Y(1560)], [X(1120), Y(1608)], [X(880), Y(1608)],
  ], [58, 44, 36, 255], 0.95);
  p.line(X(1000), Y(1560), X(1000), Y(1470), Wd(10), [58, 44, 36, 255], 0.95);
  p.polygon([[X(1005), Y(1478)], [X(1005), Y(1556)], [X(1120), Y(1540)]], [240, 232, 214, 255], 0.9);

  // 左侧松树（枝干 + 松针团）
  p.line(X(300), Y(1700), X(360), Y(1180), Wd(26), [74, 52, 38, 255], 0.95);
  p.line(X(350), Y(1320), X(620), Y(1180), Wd(16), [74, 52, 38, 255], 0.9);
  p.line(X(345), Y(1420), X(180), Y(1280), Wd(14), [74, 52, 38, 255], 0.9);
  const needleClusters: [number, number, number][] = [
    [640, 1160, 95], [560, 1210, 78], [200, 1260, 88], [280, 1320, 70], [380, 1150, 80],
  ];
  for (const [cx, cy, r] of needleClusters) {
    p.circle(X(cx), Y(cy), Wd(r), [42, 74, 52, 255], 0.9);
    for (let k = 0; k < 26; k++) {
      const a = (k / 26) * Math.PI * 2;
      const r0 = Wd(r * 0.25), r1 = Wd(r * (0.8 + 0.2 * Math.sin(k * 3.1)));
      p.line(X(cx) + Math.cos(a) * r0, Y(cy) + Math.sin(a) * r0,
        X(cx) + Math.cos(a) * r1, Y(cy) + Math.sin(a) * r1,
        Wd(5), [34, 60, 44, 255], 0.8);
    }
  }

  // 右侧枯笔枝干
  p.line(X(1760), Y(1720), X(1680), Y(1240), Wd(20), [66, 48, 36, 255], 0.9);
  p.line(X(1690), Y(1360), X(1880), Y(1260), Wd(12), [66, 48, 36, 255], 0.85);
  p.line(X(1685), Y(1300), X(1560), Y(1180), Wd(10), [66, 48, 36, 255], 0.85);
  for (const [cx, cy] of [[1880, 1250], [1560, 1170], [1700, 1230]] as [number, number][]) {
    p.circle(X(cx), Y(cy), Wd(46), [52, 84, 60, 255], 0.85);
  }

  // 飞鸟（简笔）
  for (const [bx, by, s] of [[1180, 420, 1], [1280, 380, 0.8], [1080, 470, 0.7]] as [number, number, number][]) {
    p.line(X(bx - 26 * s), Y(by), X(bx), Y(by + 12 * s), Wd(6 * s), [48, 40, 34, 255], 0.9);
    p.line(X(bx), Y(by + 12 * s), X(bx + 26 * s), Y(by), Wd(6 * s), [48, 40, 34, 255], 0.9);
  }

  // 题款竖线 + 红印章（右下角，画面内但通常落在瓶身侧缘外也无妨）
  for (let i = 0; i < 6; i++) {
    p.line(X(1880), Y(700 + i * 46), X(1880), Y(728 + i * 46), Wd(7), [44, 38, 32, 255], 0.85);
  }
  p.polygon([
    [X(1830), Y(1080)], [X(1930), Y(1080)], [X(1930), Y(1180)], [X(1830), Y(1180)],
  ], [178, 44, 38, 255], 0.9);

  return p.data;
}
