// 逆向映射 Web Worker：把 2000×2000 画稿的重计算移出主线程。
// 实际计算复用 src/core/warp.ts 的 runReverseMap（与 vitest 验收同一份代码）。
import { runReverseMap } from '../core/warp';
import type { BottleSpec, ReverseStats, ViewCamera } from '../core/types';

export interface ReverseRequest {
  kind: 'reverse';
  jobId: number;
  artWidth: number;
  artHeight: number;
  /** RGBA 画稿字节（transfer 进来） */
  artBuffer: ArrayBuffer;
  spec: BottleSpec;
  camera: ViewCamera;
  chartWidth: number;
  chartHeight: number;
  gridK?: number;
  roundtripSize?: number;
  baseColor?: [number, number, number];
}

export type WorkerMessage =
  | { kind: 'progress'; jobId: number; phase: string }
  | {
      kind: 'done';
      jobId: number;
      chartWidth: number;
      chartHeight: number;
      chartBuffer: ArrayBuffer;
      maskBuffer: ArrayBuffer;
      stats: ReverseStats;
    }
  | { kind: 'error'; jobId: number; message: string };

interface WorkerCtx {
  onmessage: ((ev: MessageEvent<ReverseRequest>) => void) | null;
  postMessage(message: WorkerMessage, transfer?: Transferable[]): void;
}

const ctx = self as unknown as WorkerCtx;

ctx.onmessage = (ev: MessageEvent<ReverseRequest>) => {
  const msg = ev.data;
  if (!msg || msg.kind !== 'reverse') return;
  try {
    const artData = new Uint8ClampedArray(msg.artBuffer);
    const result = runReverseMap({
      artWidth: msg.artWidth,
      artHeight: msg.artHeight,
      artData,
      spec: msg.spec,
      camera: msg.camera,
      chartWidth: msg.chartWidth,
      chartHeight: msg.chartHeight,
      gridK: msg.gridK ?? 640,
      roundtripSize: msg.roundtripSize ?? 800,
      baseColor: msg.baseColor,
    });
    const out: WorkerMessage = {
      kind: 'done',
      jobId: msg.jobId,
      chartWidth: msg.chartWidth,
      chartHeight: msg.chartHeight,
      chartBuffer: result.chart.buffer as ArrayBuffer,
      maskBuffer: result.mask.buffer as ArrayBuffer,
      stats: result.stats,
    };
    ctx.postMessage(out, [out.chartBuffer, out.maskBuffer]);
  } catch (err) {
    const message = err instanceof Error ? `${err.name}: ${err.message}\n${err.stack ?? ''}` : String(err);
    ctx.postMessage({ kind: 'error', jobId: msg.jobId, message });
  }
};
