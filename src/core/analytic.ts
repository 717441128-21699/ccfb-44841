// 独立解析参照解：不依赖 geometry.ts 的求交/折射实现，
// 直接从斯涅尔定律与同心圆/圆柱几何推导，供精度自检与自动化测试对照。
import type { Vec3 } from './types';
import { traceViewRay } from './geometry';
import { makeCylinderSpec, makeSphereSpec } from './bottle';

export interface AnalyticHit {
  B: Vec3;
  A: Vec3;
  tir: boolean;
  /** 内壁入射角（弧度） */
  innerIncidence: number;
}

const norm2 = (x: number, z: number): [number, number] => {
  const l = Math.hypot(x, z) || 1;
  return [x / l, z / l];
};

/** 二维同心圆环壳路径（平面内坐标：e1=眼轴方向，e2=平面内垂直方向） */
function concentricShell2D(
  D: number,
  d1: number,
  d2: number,
  Ro: number,
  Ri: number,
  ior: number,
): AnalyticHit & { dg1: number; dg2: number } {
  const dl = Math.hypot(d1, d2) || 1;
  const dx = d1 / dl, dy = d2 / dl;
  const Bcoef = 2 * D * dx;
  const Ccoef = D * D - Ro * Ro;
  const disc = Bcoef * Bcoef - 4 * Ccoef;
  if (disc < 0) return { B: [0, 0, 0], A: [0, 0, 0], tir: true, innerIncidence: 0, dg1: 0, dg2: 0 };
  const sq = Math.sqrt(disc);
  const t1 = (-Bcoef - sq) / 2;
  const t2 = (-Bcoef + sq) / 2;
  const tA = [t1, t2].filter((t) => t > 1e-9).sort((a, b) => a - b)[0];
  if (tA === undefined) {
    return { B: [0, 0, 0], A: [0, 0, 0], tir: true, innerIncidence: 0, dg1: 0, dg2: 0 };
  }
  const Ax = D + tA * dx;
  const Ay = tA * dy;
  const [nAx, nAy] = norm2(Ax, Ay);
  let cosi = -(dx * nAx + dy * nAy);
  cosi = Math.max(-1, Math.min(1, cosi));
  const sini = Math.sqrt(Math.max(0, 1 - cosi * cosi));
  const sinr = Math.min(1, sini / ior);
  const r = Math.asin(sinr);
  const nInx = -nAx, nIny = -nAy;
  const crossSign = nInx * dy - nIny * dx;
  const sign = crossSign >= 0 ? 1 : -1;
  const dg1 = nInx * Math.cos(r) - sign * nIny * Math.sin(r);
  const dg2 = sign * nInx * Math.sin(r) + nIny * Math.cos(r);
  const Bb = 2 * (Ax * dg1 + Ay * dg2);
  const Cb = Ax * Ax + Ay * Ay - Ri * Ri;
  const discB = Bb * Bb - 4 * Cb;
  if (discB < 0) {
    return { B: [0, 0, 0], A: [Ax, Ay, 0], tir: true, innerIncidence: Math.PI / 2, dg1, dg2 };
  }
  const sqB = Math.sqrt(discB);
  const tb1 = (-Bb - sqB) / 2;
  const tb2 = (-Bb + sqB) / 2;
  const tB = [tb1, tb2].filter((t) => t > 1e-9).sort((a, b) => a - b)[0];
  if (tB === undefined) {
    return { B: [0, 0, 0], A: [Ax, Ay, 0], tir: true, innerIncidence: Math.PI / 2, dg1, dg2 };
  }
  const Bx = Ax + tB * dg1;
  const By = Ay + tB * dg2;
  const [nBx, nBy] = norm2(Bx, By);
  const cosi2 = -(dg1 * nBx + dg2 * nBy);
  const i2 = Math.acos(Math.max(-1, Math.min(1, cosi2)));
  const tir = i2 > Math.asin(1 / ior) + 1e-9;
  return { B: [Bx, By, 0], A: [Ax, Ay, 0], tir, innerIncidence: i2, dg1, dg2 };
}

/** 圆柱（轴线 Y）y=0 水平面解析解，返回 3D 点 [x,0,z] */
export function analyticCylinderCentral(
  Ro: number, Ri: number, ior: number, D: number, nx: number, fovK: number,
): AnalyticHit {
  const dxRaw = nx * fovK;
  const dzRaw = -1;
  const r = concentricShell2D(D, dzRaw, dxRaw, Ro, Ri, ior);
  return {
    B: [r.B[1] as number, 0, r.B[0] as number],
    A: [r.A[1] as number, 0, r.A[0] as number],
    tir: r.tir,
    innerIncidence: r.innerIncidence,
  };
}

/** 同心球壳任意视线解析解（路径化到眼轴与视线张成的平面） */
export function analyticSphereAny(
  Ro: number, Ri: number, ior: number, D: number,
  nx: number, ny: number, fovK: number,
): AnalyticHit {
  let dx = nx * fovK, dy = ny * fovK, dz = -1;
  const dl = Math.hypot(dx, dy, dz);
  dx /= dl; dy /= dl; dz /= dl;
  const e1: Vec3 = [0, 0, 1];
  const d1 = dz;
  const px = dx, py = dy, pz = 0;
  const pl = Math.hypot(px, py, pz);
  let e2: Vec3;
  let d2: number;
  if (pl < 1e-12) {
    e2 = [1, 0, 0];
    d2 = 0;
  } else {
    e2 = [px / pl, py / pl, pz / pl];
    d2 = pl;
  }
  const r = concentricShell2D(D, d1, d2, Ro, Ri, ior);
  const B: Vec3 = [
    r.B[0] * e1[0] + r.B[1] * e2[0],
    r.B[0] * e1[1] + r.B[1] * e2[1],
    r.B[0] * e1[2] + r.B[1] * e2[2],
  ];
  const A: Vec3 = [
    r.A[0] * e1[0] + r.A[1] * e2[0],
    r.A[0] * e1[1] + r.A[1] * e2[1],
    r.A[0] * e1[2] + r.A[1] * e2[2],
  ];
  return { B, A, tir: r.tir, innerIncidence: r.innerIncidence };
}

export interface SelfCheckReport {
  cylinderMaxErrMm: number;
  sphereMaxErrMm: number;
  cylinderChecked: number;
  sphereChecked: number;
  cylinderTirMismatch: number;
  sphereTirMismatch: number;
  cylinderTirRays: number;
  sphereTirRays: number;
  pass: boolean;
}

/** 应用内“物理精度自检”：用与验收测试同口径的网格对照解析解 */
export function runPhysicsSelfCheck(): SelfCheckReport {
  const D = 130;
  // 圆柱基准
  const cRo = 20, cT = 2.5, cIor = 1.5, cFov = 0.22;
  let cMax = 0, cChecked = 0, cMis = 0, cTir = 0;
  const cSpec = makeCylinderSpec({ outerR: cRo, wallT: cT, ior: cIor });
  for (let k = 0; k <= 200; k++) {
    const nx = -1 + (2 * k) / 200;
    const dl = Math.hypot(nx * cFov, 1);
    const d: Vec3 = [nx * cFov / dl, 0, -1 / dl];
    const tr = traceViewRay([0, 0, D], d, cSpec);
    const ref = analyticCylinderCentral(cRo, cRo - cT, cIor, D, nx, cFov);
    if (!tr.hitInner || !tr.innerPoint) continue;
    cChecked++;
    cMax = Math.max(cMax, Math.hypot(
      tr.innerPoint[0] - ref.B[0], tr.innerPoint[1] - ref.B[1], tr.innerPoint[2] - ref.B[2]));
    if (tr.tir) cTir++;
    if (tr.tir !== ref.tir) cMis++;
  }
  // 球基准
  const sRo = 22, sT = 3, sIor = 1.52, sFov = 0.2;
  const sSpec = makeSphereSpec({ outerR: sRo, wallT: sT, ior: sIor });
  let sMax = 0, sChecked = 0, sMis = 0, sTir = 0;
  for (let iy = -6; iy <= 6; iy++) {
    const ny = iy / 6;
    for (let ix = -8; ix <= 8; ix++) {
      const nx = ix / 8;
      const dl = Math.hypot(nx * sFov, ny * sFov, -1);
      const d: Vec3 = [nx * sFov / dl, ny * sFov / dl, -1 / dl];
      const tr = traceViewRay([0, 0, D], d, sSpec);
      const ref = analyticSphereAny(sRo, sRo - sT, sIor, D, nx, ny, sFov);
      if (!tr.hitInner || !tr.innerPoint) continue;
      sChecked++;
      sMax = Math.max(sMax, Math.hypot(
        tr.innerPoint[0] - ref.B[0], tr.innerPoint[1] - ref.B[1], tr.innerPoint[2] - ref.B[2]));
      if (tr.tir) sTir++;
      if (tr.tir !== ref.tir) sMis++;
    }
  }
  return {
    cylinderMaxErrMm: cMax,
    sphereMaxErrMm: sMax,
    cylinderChecked: cChecked,
    sphereChecked: sChecked,
    cylinderTirMismatch: cMis,
    sphereTirMismatch: sMis,
    cylinderTirRays: cTir,
    sphereTirRays: sTir,
    pass: cMax < 0.1 && sMax < 0.1 && cMis === 0 && sMis === 0,
  };
}
