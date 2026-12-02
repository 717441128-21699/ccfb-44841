// 轻量三维向量运算（热路径使用，避免不必要的对象分配）
import type { Vec3 } from './types';

export const v = (x: number, y: number, z: number): Vec3 => [x, y, z];

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

export const normalize = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (l < 1e-15) return [0, 0, 0];
  return [a[0] / l, a[1] / l, a[2] / l];
};

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const deg2rad = (d: number): number => (d * Math.PI) / 180;
export const rad2deg = (r: number): number => (r * 180) / Math.PI;

/**
 * 斯涅尔折射（向量形式，与 GLSL refract 同式）。
 * @param I 入射方向（单位，指向界面）
 * @param N 界面法线（单位，任意朝向；内部统一为 dot(I,N)≤0、朝向光线来侧）
 * @param eta n1/n2（入射侧折射率 / 出射侧折射率）
 * @returns 折射方向；若发生全反射返回 null
 */
export function refract(I: Vec3, N: Vec3, eta: number): Vec3 | null {
  // 统一法线朝向入射侧：dot(I, N_face) <= 0
  let nx = N[0], ny = N[1], nz = N[2];
  let c = I[0] * nx + I[1] * ny + I[2] * nz;
  if (c > 0) {
    nx = -nx; ny = -ny; nz = -nz;
    c = -c;
  }
  // c = cos(π - θi) = -cos θi；sin²θt = eta² sin²θi
  const sin2t = eta * eta * (1 - c * c);
  if (sin2t > 1 + 1e-12) return null; // 全反射
  const cost = Math.sqrt(Math.max(0, 1 - sin2t)); // cos θt ≥ 0
  // T = eta*I - (eta*c + cost) * N_face
  const k = eta * c + cost;
  return [
    eta * I[0] - k * nx,
    eta * I[1] - k * ny,
    eta * I[2] - k * nz,
  ];
}

/** 菲涅尔反射率（Schlick 近似，非偏振），用于叠加玻璃反光 */
export function fresnelSchlick(cosTheta: number, n1: number, n2: number): number {
  const r0 = ((n1 - n2) / (n1 + n2)) ** 2;
  const c = clamp(cosTheta, 0, 1);
  return r0 + (1 - r0) * (1 - c) ** 5;
}
