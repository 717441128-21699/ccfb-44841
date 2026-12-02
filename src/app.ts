// 应用状态仓库 + 导航 + 逆向 Worker 调度 + 浏览器自动化用调试 API。
import { buildBottle, canonicalCamera, DEFAULT_PARAMS } from './core/bottle';
import type { BottleParams, BottleSpec, ReverseStats, ViewCamera } from './core/types';
import { runPhysicsSelfCheck } from './core/analytic';
import { measureDistortion } from './core/warp';
import type { DistortionMeasure } from './core/warp';
import { traceViewRay } from './core/geometry';
import { composeArtworkData, defaultPlacement } from './ui/artwork';
import type { PlacementState } from './ui/artwork';
import type { ReverseRequest, WorkerMessage } from './workers/reverse.worker';
import type { BottleRenderer } from './gl/BottleRenderer';

export type PageId = 'design' | 'place' | 'reverse' | 'preview';
export const PAGES: { id: PageId; index: string; title: string; subtitle: string }[] = [
  { id: 'design', index: '01', title: '瓶型设计', subtitle: '几段旋转曲面拼成瓶身，调壁厚与折射率' },
  { id: 'place', index: '02', title: '画稿放置', subtitle: '放入希望从正面看到的画稿，对准可画区域' },
  { id: 'reverse', index: '03', title: '内壁反画稿', subtitle: '按双界面折射反推内壁该画的内容与禁画带' },
  { id: 'preview', index: '04', title: '转瓶预览', subtitle: 'WebGL2 实时折射，转动瓶子看各角度效果' },
];

export interface ReverseJob {
  chart: Uint8ClampedArray;
  mask: Uint8Array;
  width: number;
  height: number;
  stats: ReverseStats;
  specSig: string;
  artSize: number;
}

export interface AppState {
  page: PageId;
  params: BottleParams;
  spec: BottleSpec;
  camera: ViewCamera;
  placement: PlacementState;
  reverse: ReverseJob | null;
  reverseBusy: boolean;
  reverseError: string | null;
  progressPhase: string;
  selfCheck: ReturnType<typeof runPhysicsSelfCheck> | null;
  distortion: DistortionMeasure | null;
  fps: number;
}

type Listener = () => void;

export class App {
  state: AppState;
  private listeners = new Set<Listener>();
  private worker: Worker | null = null;
  private pending = new Map<number, { resolve: (m: Extract<WorkerMessage, { kind: 'done' }>) => void; reject: (e: Error) => void }>();
  private jobSeq = 1;
  renderer: BottleRenderer | null = null;

  constructor() {
    const params: BottleParams = { ...DEFAULT_PARAMS };
    const spec = buildBottle(params);
    this.state = {
      page: 'design',
      params,
      spec,
      camera: canonicalCamera(spec),
      placement: defaultPlacement(),
      reverse: null,
      reverseBusy: false,
      reverseError: null,
      progressPhase: '',
      selfCheck: null,
      distortion: null,
      fps: 0,
    };
    // 设计页的实时畸变指标
    this.refreshDistortion();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(): void {
    for (const fn of this.listeners) fn();
  }

  navigate(page: PageId): void {
    if (this.state.page === page) return;
    this.state.page = page;
    this.emit();
  }

  setParams(patch: Partial<BottleParams>): void {
    this.state.params = { ...this.state.params, ...patch };
    this.state.spec = buildBottle(this.state.params);
    this.state.camera = canonicalCamera(this.state.spec);
    this.refreshDistortion();
    this.emit();
  }

  setPlacement(patch: Partial<PlacementState>): void {
    this.state.placement = { ...this.state.placement, ...patch };
    this.emit();
  }

  refreshDistortion(): void {
    try {
      this.state.distortion = measureDistortion(this.state.spec, this.state.camera, 150);
    } catch {
      this.state.distortion = null;
    }
  }

  runSelfCheck(): void {
    this.state.selfCheck = runPhysicsSelfCheck();
    this.emit();
  }

  specSignature(): string {
    return JSON.stringify(this.state.params);
  }
  reverseStale(): boolean {
    return !!this.state.reverse && this.state.reverse.specSig !== this.specSignature();
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./workers/reverse.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<WorkerMessage>) => {
      const msg = ev.data;
      const job = this.pending.get(msg.jobId);
      if (!job) return;
      this.pending.delete(msg.jobId);
      if (msg.kind === 'done') job.resolve(msg);
      else if (msg.kind === 'error') job.reject(new Error(msg.message));
    };
    worker.onerror = (ev) => {
      const err = new Error(ev.message || 'Worker 运行错误');
      for (const [, job] of this.pending) job.reject(err);
      this.pending.clear();
    };
    this.worker = worker;
    return worker;
  }

  /** 用当前放置稿在 Worker 中执行 2000² 反推 */
  async runReverse(chartSize = 2000): Promise<ReverseJob> {
    if (this.state.reverseBusy) throw new Error('已有反推任务在运行');
    this.state.reverseBusy = true;
    this.state.reverseError = null;
    this.state.progressPhase = '合成画稿…';
    this.emit();
    // 让 UI 有机会渲染进度
    await new Promise((r) => setTimeout(r, 30));
    try {
      const image = composeArtworkData(chartSize, this.state.placement);
      const artBuffer = image.data.buffer.slice(0) as ArrayBuffer;
      this.state.progressPhase = '双界面折射逆向映射…';
      this.emit();

      const jobId = this.jobSeq++;
      const req: ReverseRequest = {
        kind: 'reverse',
        jobId,
        artWidth: chartSize,
        artHeight: chartSize,
        artBuffer,
        spec: this.state.spec,
        camera: this.state.camera,
        chartWidth: chartSize,
        chartHeight: chartSize,
        gridK: 640,
        roundtripSize: 800,
      };
      const done = await new Promise<Extract<WorkerMessage, { kind: 'done' }>>((resolve, reject) => {
        this.pending.set(jobId, { resolve, reject });
        this.getWorker().postMessage(req, [artBuffer]);
      });

      const job: ReverseJob = {
        chart: new Uint8ClampedArray(done.chartBuffer),
        mask: new Uint8Array(done.maskBuffer),
        width: done.chartWidth,
        height: done.chartHeight,
        stats: done.stats,
        specSig: this.specSignature(),
        artSize: chartSize,
      };
      this.state.reverse = job;
      this.state.reverseBusy = false;
      this.state.progressPhase = '完成';
      this.emit();
      return job;
    } catch (err) {
      this.state.reverseBusy = false;
      this.state.reverseError = err instanceof Error ? err.message : String(err);
      this.emit();
      throw err;
    }
  }

  setFps(fps: number): void {
    this.state.fps = fps;
  }

  /**
   * 浏览器自动化/GPU 校验：在离屏浮点目标渲染 N×N 调试落点，
   * 与同一相机/旋转下的 CPU 追踪逐像素对照。
   */
  async debugHitParity(w = 320, h = 240): Promise<{
    checked: number; maxErrMm: number; tirMismatch: number;
    hist: Record<string, number>; worst: Array<{ c: number; r: number; err: number; gpu: number[]; cpu: number[]; gpuTir: number; cpuTir: boolean }>;
  }> {
    if (!this.renderer) throw new Error('预览渲染器未就绪（请先进入转瓶预览页）');
    this.renderer.setView({ yaw: 0, pitch: 0, fovMul: 1 });
    const gpu = this.renderer.renderDebugFloat(w, h, 0, 0);
    const cam = this.state.camera;
    let maxErr = 0, checked = 0, tirMis = 0;
    const hist = { lt0p01: 0, lt0p1: 0, lt1: 0, lt10: 0, ge10: 0 };
    const worst: Array<{ c: number; r: number; err: number; gpu: number[]; cpu: number[]; gpuTir: number; cpuTir: boolean }> = [];
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        // readPixels 自底向上；调试 shader 的 NDC 来自全屏三角形 vNdc（y 向上）
        const nx = (2 * (c + 0.5)) / w - 1;
        const ny = -1 + (2 * (r + 0.5)) / h;
        const f = cam.fovK;
        const dl = Math.hypot(nx * f * (w / h), ny * f, -1);
        const dir: [number, number, number] = [
          (nx * f * (w / h)) / dl, (ny * f) / dl, -1 / dl,
        ];
        const tr = traceViewRay(cam.eye, dir, this.state.spec);
        const pi = (r * w + c) * 4;
        if (!tr.hitInner || !tr.innerPoint) continue;
        checked++;
        const gx = gpu[pi], gy = gpu[pi + 1], gz = gpu[pi + 2];
        const ex = gx - tr.innerPoint[0];
        const ey = gy - tr.innerPoint[1];
        const ez = gz - tr.innerPoint[2];
        const err = Math.hypot(ex, ey, ez);
        maxErr = Math.max(maxErr, err);
        if (err < 0.01) hist.lt0p01++; else if (err < 0.1) hist.lt0p1++; else if (err < 1) hist.lt1++; else if (err < 10) hist.lt10++; else hist.ge10++;
        const gpuTir = gpu[pi + 3] > 0.5 ? 1 : 0;
        if (gpuTir !== (tr.tir ? 1 : 0)) tirMis++;
        worst.push({ c, r, err, gpu: [gx, gy, gz], cpu: [tr.innerPoint[0], tr.innerPoint[1], tr.innerPoint[2]], gpuTir, cpuTir: tr.tir });
      }
    }
    worst.sort((a, b) => b.err - a.err);
    return { checked, maxErrMm: maxErr, tirMismatch: tirMis, hist, worst: worst.slice(0, 12) };
  }
}
