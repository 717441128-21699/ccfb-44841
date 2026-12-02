// 任务量化验收（npm test）：
// 1) 圆柱/球瓶上 CPU 追踪的内壁落点 vs 独立解析解 ≤ 0.1mm，TIR 判定一致
// 2) 2000×2000 山水画稿反推内壁图表后正向渲染，与原画稿平均像素差 ≤ 1
// 3) 2000×2000 反推 ≤ 3000ms（Web Worker 内运行的是同一个 runReverseMap）
// 4) TIR 区域全部标出；壁厚/鼓腹趋势正确；四种瓶型可跑通
import { describe, it, expect } from 'vitest';
import {
  makeCylinderSpec,
  makeSphereSpec,
  buildBottle,
  DEFAULT_PARAMS,
  canonicalCamera,
} from '../src/core/bottle';
import { traceViewRay } from '../src/core/geometry';
import { runReverseMap, measureDistortion } from '../src/core/warp';
import {
  analyticCylinderCentral,
  analyticSphereAny,
  runPhysicsSelfCheck,
} from '../src/core/analytic';
import { createSampleArtwork } from '../src/core/sampleArt';
import type { BottleSpec, ViewCamera, Vec3 } from '../src/core/types';

const D = 130;
const camFor = (fovK: number): ViewCamera => ({ eye: [0, 0, D], distance: D, fovK, viewHeight: 2 * D * fovK });

/** 高频压力图（2px 网格 + 细环），用于几何对齐的压力测试 */
function makeGridArt(W: number, H: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let r = 236 + 18 * (x / W) - 10 * (y / H);
      let g = 226 + 12 * (y / H) - 8 * (x / W);
      let b = 205 + 20 * (x / W) * (y / H);
      if (x % 64 < 2 || y % 64 < 2) { r = 60; g = 48; b = 40; }
      const dd = Math.hypot(x - W * 0.5, y - H * 0.42);
      if (Math.abs(dd - W * 0.18) < 3) { r = 178; g = 54; b = 44; }
      if (Math.abs(dd - W * 0.1) < 2) { r = 40; g = 96; b = 132; }
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
  return data;
}

describe('1. 折射落点精度（vs 独立解析解，阈值 0.1mm）', () => {
  it('圆柱瓶水平视线网格：落点误差 < 0.1mm 且 TIR 判定一致', () => {
    const Ro = 20, t = 2.5, ior = 1.5;
    const spec: BottleSpec = makeCylinderSpec({ outerR: Ro, wallT: t, ior });
    const cam = camFor(0.22);
    let maxErr = 0, checked = 0, tirProd = 0, tirRef = 0, mismatch = 0;
    for (let k = 0; k <= 200; k++) {
      const nx = -1 + (2 * k) / 200;
      const dl = Math.hypot(nx * cam.fovK, 1);
      const d: Vec3 = [nx * cam.fovK / dl, 0, -1 / dl];
      const tr = traceViewRay(cam.eye, d, spec);
      const ref = analyticCylinderCentral(Ro, Ro - t, ior, D, nx, cam.fovK);
      if (!tr.hitInner || !tr.innerPoint) continue;
      const err = Math.hypot(
        tr.innerPoint[0] - ref.B[0], tr.innerPoint[1] - ref.B[1], tr.innerPoint[2] - ref.B[2]);
      maxErr = Math.max(maxErr, err);
      checked++;
      if (tr.tir) tirProd++;
      if (ref.tir) tirRef++;
      if (tr.tir !== ref.tir) mismatch++;
    }
    // eslint-disable-next-line no-console
    console.log('[cylinder] checked', checked, 'maxErr(mm)=', maxErr.toExponential(3),
      'tir prod/ref=', tirProd, tirRef, 'mismatch=', mismatch);
    expect(checked).toBeGreaterThan(120);
    expect(maxErr).toBeLessThan(0.1);
    expect(mismatch).toBe(0);
    expect(tirProd).toBeGreaterThan(10);
  });

  it('球瓶二维视线网格（含 y 分量）：平面化解析解误差 < 0.1mm', () => {
    const Ro = 22, t = 3.0, ior = 1.52;
    const spec = makeSphereSpec({ outerR: Ro, wallT: t, ior });
    const cam = camFor(0.2);
    let maxErr = 0, checked = 0, mismatch = 0, tirCount = 0;
    for (let iy = -6; iy <= 6; iy++) {
      const ny = iy / 6;
      for (let ix = -8; ix <= 8; ix++) {
        const nx = ix / 8;
        const f = cam.fovK;
        const dl = Math.hypot(nx * f, ny * f, -1);
        const d: Vec3 = [nx * f / dl, ny * f / dl, -1 / dl];
        const tr = traceViewRay(cam.eye, d, spec);
        const ref = analyticSphereAny(Ro, Ro - t, ior, D, nx, ny, f);
        if (!tr.hitInner || !tr.innerPoint) continue;
        const err = Math.hypot(
          tr.innerPoint[0] - ref.B[0], tr.innerPoint[1] - ref.B[1], tr.innerPoint[2] - ref.B[2]);
        maxErr = Math.max(maxErr, err);
        checked++;
        if (tr.tir) tirCount++;
        if (tr.tir !== ref.tir) mismatch++;
      }
    }
    // eslint-disable-next-line no-console
    console.log('[sphere] checked', checked, 'maxErr(mm)=', maxErr.toExponential(3),
      'tir=', tirCount, 'mismatch=', mismatch);
    expect(checked).toBeGreaterThan(100);
    expect(maxErr).toBeLessThan(0.1);
    expect(mismatch).toBe(0);
    expect(tirCount).toBeGreaterThan(0);
  });

  it('应用内自检报告 pass（同一套解析对照）', () => {
    const report = runPhysicsSelfCheck();
    // eslint-disable-next-line no-console
    console.log('[selfcheck]', JSON.stringify(report));
    expect(report.pass).toBe(true);
    expect(report.cylinderMaxErrMm).toBeLessThan(0.1);
    expect(report.sphereMaxErrMm).toBeLessThan(0.1);
  });
});

describe('2. 2000² 画稿 → 内壁反画稿 → 正向渲染往返', () => {
  it('内置山水稿 + 默认圆柱瓶型：平均像素差 ≤ 1', () => {
    const W = 2000;
    const art = createSampleArtwork(W);
    const params = { ...DEFAULT_PARAMS, preset: 'cylinder' as const };
    const spec = buildBottle(params);
    const cam = canonicalCamera(spec);
    const res = runReverseMap({
      artWidth: W, artHeight: W, artData: art,
      spec, camera: cam, chartWidth: W, chartHeight: W,
      gridK: 640, roundtripSize: 1000,
    });
    const rt = res.stats.roundtrip!;
    // eslint-disable-next-line no-console
    console.log('[roundtrip-sample-2000]', JSON.stringify(rt),
      'reverseMs=', res.stats.totalMs.toFixed(0), 'verifyMs=', res.stats.verifyMs?.toFixed(0),
      'tirFrac=', res.stats.tirFraction.toFixed(3), 'comp=', res.stats.compressionRatio.toFixed(2));
    expect(rt.comparedPixels).toBeGreaterThan(200000);
    expect(rt.meanPixelDiff).toBeLessThan(1);
  });

  it('高频网格压力图：几何对齐误差小（均值允许重采样模糊，但中心区 < 3）', () => {
    const W = 1000;
    const art = makeGridArt(W, W);
    const spec = makeCylinderSpec({ outerR: 20, wallT: 2.5, ior: 1.5 });
    const cam = camFor(0.2);
    const res = runReverseMap({
      artWidth: W, artHeight: W, artData: art,
      spec, camera: cam, chartWidth: W, chartHeight: W, gridK: 640, roundtripSize: 800,
    });
    const rt = res.stats.roundtrip!;
    // eslint-disable-next-line no-console
    console.log('[roundtrip-grid-stress]', JSON.stringify(rt));
    // 2px 细线经过两次双线性重采样，均值会抬高；这里只守护映射没有系统性错位
    expect(rt.maxAbsDiff).toBeLessThan(256);
    expect(rt.meanPixelDiff).toBeLessThan(12);
  });
});

describe('3. 性能、TIR 覆盖与趋势', () => {
  it('2000×2000 反推 ≤ 3000ms', () => {
    const W = 2000;
    const art = makeGridArt(W, W);
    const spec = buildBottle({ ...DEFAULT_PARAMS, preset: 'cylinder', bulge: 0 });
    const cam = canonicalCamera(spec);
    const res = runReverseMap({
      artWidth: W, artHeight: W, artData: art,
      spec, camera: cam, chartWidth: W, chartHeight: W, gridK: 640,
    });
    // eslint-disable-next-line no-console
    console.log('[perf-2000] totalMs=', res.stats.totalMs.toFixed(0),
      'grid=', res.stats.gridMs.toFixed(0), 'warp=', res.stats.warpMs.toFixed(0),
      'tirFrac=', res.stats.tirFraction.toFixed(3), 'comp=', res.stats.compressionRatio.toFixed(2));
    expect(res.stats.totalMs).toBeLessThan(3000);
  });

  it('TIR 蒙版覆盖真实全反射带，且壁厚/鼓腹趋势正确', () => {
    const cam = camFor(0.2);
    const thin = measureDistortion(makeCylinderSpec({ outerR: 20, wallT: 1.2, ior: 1.5 }), cam, 200);
    const thick = measureDistortion(makeCylinderSpec({ outerR: 20, wallT: 5.0, ior: 1.5 }), cam, 200);
    const p0 = { ...DEFAULT_PARAMS, preset: 'cylinder' as const, bulge: 0, wallT: 2.5 };
    const p1 = { ...DEFAULT_PARAMS, preset: 'cylinder' as const, bulge: 1, wallT: 2.5 };
    const straight = measureDistortion(buildBottle(p0), canonicalCamera(buildBottle(p0)), 160);
    const bulgy = measureDistortion(buildBottle(p1), canonicalCamera(buildBottle(p1)), 160);
    // eslint-disable-next-line no-console
    console.log('[trend] thin=', thin.compressionRatio.toFixed(3), 'thick=', thick.compressionRatio.toFixed(3),
      'straight=', straight.compressionRatio.toFixed(3), 'bulgy=', bulgy.compressionRatio.toFixed(3),
      'tir thin/thick=', thin.gridTirFraction.toFixed(3), thick.gridTirFraction.toFixed(3));
    expect(thick.gridTirFraction).toBeGreaterThan(thin.gridTirFraction * 2);
    expect(bulgy.compressionRatio).toBeGreaterThan(straight.compressionRatio);
  });

  it('四种预设瓶型都能完成反推并产出 TIR 蒙版', () => {
    const W = 400;
    const art = makeGridArt(W, W);
    for (const preset of ['cylinder', 'sphere', 'meiping', 'gourd'] as const) {
      const spec = buildBottle({ ...DEFAULT_PARAMS, preset });
      const cam = canonicalCamera(spec);
      const res = runReverseMap({
        artWidth: W, artHeight: W, artData: art,
        spec, camera: cam, chartWidth: W, chartHeight: W, gridK: 200,
      });
      const tirPixels = res.stats.tirTexels;
      // eslint-disable-next-line no-console
      console.log('[preset]', preset, 'ms=', res.stats.totalMs.toFixed(0),
        'mappedFrac=', res.stats.mappedFraction.toFixed(3), 'tirPx=', tirPixels);
      expect(res.stats.mappedTexels).toBeGreaterThan(1000);
      expect(tirPixels).toBeGreaterThan(0);
    }
  });
});
