// 画稿合成：把用户上传的图片或内置山水稿按 适配/缩放/旋转/位移 合成到方形工作画布，
// 并把瓶型视野蒙版（可见区/全反射带）叠加到放置预览上，引导用户把画面放在可画区域。
import { createSampleArtwork } from '../core/sampleArt';
import { computeViewMask } from '../core/warp';
import type { BottleSpec, ViewCamera } from '../core/types';

export type FitMode = 'contain' | 'cover' | 'fill';

export interface PlacementState {
  source: CanvasImageSource | null;
  sourceName: string;
  sourceWidth: number;
  sourceHeight: number;
  fit: FitMode;
  /** 用户缩放倍率（1 = 按 fit 适配） */
  scale: number;
  /** 旋转角度（度） */
  rotation: number;
  /** 水平位移（占画布边长比例，-0.5..0.5） */
  offsetX: number;
  offsetY: number;
}

export function defaultPlacement(): PlacementState {
  return {
    source: null, // 懒加载内置样稿
    sourceName: '内置山水稿',
    sourceWidth: 2000,
    sourceHeight: 2000,
    fit: 'contain',
    scale: 1,
    rotation: 0,
    offsetX: 0,
    offsetY: 0,
  };
}

let sampleCanvas2000: HTMLCanvasElement | null = null;

/** 内置山水稿的 2000² canvas（懒加载，全局复用） */
export function getSampleCanvas(size = 2000): HTMLCanvasElement {
  if (size === 2000 && sampleCanvas2000) return sampleCanvas2000;
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const data = createSampleArtwork(size);
  ctx.putImageData(new ImageData(data, size, size), 0, 0);
  if (size === 2000) sampleCanvas2000 = canvas;
  return canvas;
}

export function resolveSource(p: PlacementState): CanvasImageSource {
  return p.source ?? getSampleCanvas();
}

/** 把当前放置状态合成到 size×size 画布（不绘制引导蒙版），返回 canvas */
export function composeArtwork(size: number, p: PlacementState, paper = '#f1e8d6'): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, size, size);

  const src = resolveSource(p);
  const sw = p.sourceWidth || (src as HTMLImageElement).naturalWidth || (src as HTMLCanvasElement).width || size;
  const sh = p.sourceHeight || (src as HTMLImageElement).naturalHeight || (src as HTMLCanvasElement).height || size;

  let baseW: number, baseH: number;
  if (p.fit === 'fill') {
    baseW = size; baseH = size;
  } else if (p.fit === 'cover') {
    const k = Math.max(size / sw, size / sh);
    baseW = sw * k; baseH = sh * k;
  } else {
    const k = Math.min(size / sw, size / sh);
    baseW = sw * k; baseH = sh * k;
  }
  const dw = baseW * p.scale;
  const dh = baseH * p.scale;

  ctx.save();
  ctx.translate(size / 2 + p.offsetX * size, size / 2 + p.offsetY * size);
  ctx.rotate((p.rotation * Math.PI) / 180);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
  return canvas;
}

/** 合成 2000² 反推输入的 RGBA 字节 */
export function composeArtworkData(size: number, p: PlacementState): ImageData {
  const canvas = composeArtwork(size, p);
  return canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, size, size);
}

/**
 * 在预览画布上叠加瓶型视野引导：
 * 绿色=正面可见内壁区域，红色=全反射禁画带，灰色透明=瓶外。
 * 返回用于 DOM 图例的统计。
 */
export function drawGuideOverlay(
  ctx: CanvasRenderingContext2D,
  viewSize: number,
  spec: BottleSpec,
  camera: ViewCamera,
  maskRes = 420,
): { validFrac: number; tirFrac: number } {
  const mask = computeViewMask(spec, camera, maskRes, maskRes);
  const overlay = document.createElement('canvas');
  overlay.width = maskRes; overlay.height = maskRes;
  const octx = overlay.getContext('2d')!;
  const img = octx.createImageData(maskRes, maskRes);
  let valid = 0, tir = 0;
  for (let i = 0; i < maskRes * maskRes; i++) {
    const m = mask[i];
    const o = i * 4;
    if (m === 1) {
      valid++;
      img.data[o] = 38; img.data[o + 1] = 138; img.data[o + 2] = 104; img.data[o + 3] = 64;
    } else if (m === 2) {
      tir++;
      img.data[o] = 224; img.data[o + 1] = 58; img.data[o + 2] = 44; img.data[o + 3] = 120;
    } else {
      img.data[o + 3] = 0;
    }
  }
  octx.putImageData(img, 0, 0);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(overlay, 0, 0, viewSize, viewSize);
  ctx.restore();
  const total = maskRes * maskRes;
  return { validFrac: valid / total, tirFrac: tir / total };
}
