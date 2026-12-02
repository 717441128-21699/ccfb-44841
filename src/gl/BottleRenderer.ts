// WebGL2 瓶体折射预览渲染器：单 pass 全屏光线追踪，
// 与 CPU 核心共用瓶型数据与相机/旋转约定；提供浮点调试通道做 GPU↔CPU 落点对照。
import { FRAGMENT_SHADER, MAX_SEG, VERTEX_SHADER } from './shaders';
import type { BottleSpec } from '../core/types';

export interface ViewState {
  yaw: number;
  pitch: number;
  /** fovK 缩放（滚轮变焦），1 = 标准正面相机 */
  fovMul: number;
  showMask: boolean;
  showEffects: boolean;
  rawMode: boolean;
  /** 渲染分辨率倍率（自适应降质保帧） */
  quality: number;
}

export const DEFAULT_VIEW: ViewState = {
  yaw: 0,
  pitch: 0,
  fovMul: 1,
  showMask: true,
  showEffects: true,
  rawMode: false,
  quality: 1,
};

export interface DebugHitReport {
  width: number;
  height: number;
  checked: number;
  maxErrMm: number;
  tirMismatch: number;
  gpuMissing: number;
}

export class BottleRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private paintTex: WebGLTexture;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private spec: BottleSpec | null = null;
  private camDistance = 130;
  private camFovK = 0.3;
  private view: ViewState = { ...DEFAULT_VIEW };
  private dprCap = 1.5;
  private extFloat: { colorBufferFloat?: unknown } | null = null;

  // 调试离屏浮点目标
  private dbgTex: WebGLTexture | null = null;
  private dbgFbo: WebGLFramebuffer | null = null;
  private dbgW = 0;
  private dbgH = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    this.extFloat = gl.getExtension('EXT_color_buffer_float');

    this.program = this.createProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    const names = [
      'uResolution', 'uCamEye', 'uFovK', 'uAspect', 'uRot', 'uRotInv', 'uIor',
      'uInnerYMin', 'uInnerYMax', 'uOuterCount', 'uInnerCount',
      'uOuterSeg', 'uOuterKind', 'uInnerSeg', 'uInnerKind',
      'uPaint', 'uShowMask', 'uShowEffects', 'uDebugMode',
    ];
    for (const n of names) this.loc[n] = gl.getUniformLocation(this.program, n);

    // 全屏三角形
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('无法创建 VAO');
    this.vao = vao;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(this.program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    // 画稿纹理（初始 1×1 米白）
    const tex = gl.createTexture();
    if (!tex) throw new Error('无法创建纹理');
    this.paintTex = tex;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([244, 240, 230, 255]));
  }

  private createShader(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type);
    if (!sh) throw new Error('无法创建 shader');
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) ?? 'unknown shader error';
      throw new Error(`Shader 编译失败: ${log}`);
    }
    return sh;
  }

  private createProgram(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const p = gl.createProgram();
    if (!p) throw new Error('无法创建 program');
    gl.attachShader(p, this.createShader(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, this.createShader(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`Program 链接失败: ${gl.getProgramInfoLog(p)}`);
    }
    return p;
  }

  setSpec(spec: BottleSpec, cameraDistance: number, cameraFovK: number): void {
    this.spec = spec;
    this.camDistance = cameraDistance;
    this.camFovK = cameraFovK;
    const gl = this.gl;
    gl.useProgram(this.program);
    this.uploadSegments('uOuterSeg', 'uOuterKind', spec.outer);
    this.uploadSegments('uInnerSeg', 'uInnerKind', spec.inner);
    gl.uniform1i(this.loc.uOuterCount, Math.min(spec.outer.length, MAX_SEG));
    gl.uniform1i(this.loc.uInnerCount, Math.min(spec.inner.length, MAX_SEG));
    gl.uniform1f(this.loc.uIor, spec.ior);
    gl.uniform1f(this.loc.uInnerYMin, spec.innerYMin);
    gl.uniform1f(this.loc.uInnerYMax, spec.innerYMax);
  }

  private uploadSegments(vecName: string, kindName: string, segs: BottleSpec['outer']): void {
    const gl = this.gl;
    const vec = new Float32Array(MAX_SEG * 4);
    const kind = new Float32Array(MAX_SEG);
    const n = Math.min(segs.length, MAX_SEG);
    for (let i = 0; i < n; i++) {
      const s = segs[i];
      if (s.kind === 'line') {
        kind[i] = 0;
        vec[i * 4 + 0] = s.r0; vec[i * 4 + 1] = s.y0;
        vec[i * 4 + 2] = s.r1; vec[i * 4 + 3] = s.y1;
      } else {
        kind[i] = 1;
        vec[i * 4 + 0] = s.yc; vec[i * 4 + 1] = s.R;
        vec[i * 4 + 2] = s.phiMin; vec[i * 4 + 3] = s.phiMax;
      }
    }
    gl.uniform4fv(this.loc[vecName], vec);
    gl.uniform1fv(this.loc[kindName], kind);
  }

  uploadPaint(data: Uint8ClampedArray, w: number, h: number): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.paintTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }

  setView(patch: Partial<ViewState>): void {
    this.view = { ...this.view, ...patch };
  }

  getView(): ViewState {
    return { ...this.view };
  }

  /** 按 CSS 尺寸 × DPR × quality 调整绘制缓冲 */
  resize(): boolean {
    const canvas = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, this.dprCap);
    const q = this.view.quality;
    const w = Math.max(2, Math.round(canvas.clientWidth * dpr * q));
    const h = Math.max(2, Math.round(canvas.clientHeight * dpr * q));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
      return true;
    }
    return false;
  }

  private rotationMatrices(yaw: number, pitch: number): { m: Float32Array; inv: Float32Array } {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cx = Math.cos(pitch), sx = Math.sin(pitch);
    const mRow = [
      [cy, sy * sx, sy * cx],
      [0, cx, -sx],
      [-sy, cy * sx, cy * cx],
    ];
    const m = new Float32Array(9);
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 3 + r] = mRow[r][c];
    const inv = new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
    return { m, inv };
  }

  private applyCommonUniforms(debug: boolean, w: number, h: number): void {
    const gl = this.gl;
    const v = this.view;
    const { m, inv } = this.rotationMatrices(v.yaw, v.pitch);
    gl.useProgram(this.program);
    gl.uniform2f(this.loc.uResolution, w, h);
    gl.uniform3f(this.loc.uCamEye, 0, 0, this.camDistance);
    gl.uniform1f(this.loc.uFovK, this.camFovK * v.fovMul);
    gl.uniform1f(this.loc.uAspect, w / h);
    gl.uniformMatrix3fv(this.loc.uRot, false, m);
    gl.uniformMatrix3fv(this.loc.uRotInv, false, inv);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.paintTex);
    gl.uniform1i(this.loc.uPaint, 0);
    gl.uniform1f(this.loc.uShowMask, v.showMask ? 1 : 0);
    gl.uniform1f(this.loc.uShowEffects, v.showEffects ? 1 : 0);
    gl.uniform1f(this.loc.uDebugMode, debug ? 1 : 0);
  }

  render(): void {
    const gl = this.gl;
    this.resize();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.applyCommonUniforms(false, this.canvas.width, this.canvas.height);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** 同步截图（需在点击事件同一任务内调用） */
  screenshotDataUrl(): string {
    this.render();
    return this.canvas.toDataURL('image/png');
  }

  /**
   * 离屏 RGBA32F 调试渲染：返回每个像素的局部内壁落点 B.xyz 与 TIR 标志。
   * 行序为 WebGL readPixels 自底向上。
   */
  renderDebugFloat(w: number, h: number, yaw: number, pitch: number): Float32Array {
    const gl = this.gl;
    if (!this.extFloat) throw new Error('浏览器不支持 EXT_color_buffer_float，无法做浮点落点校验');
    if (!this.dbgTex || this.dbgW !== w || this.dbgH !== h) {
      if (this.dbgTex) gl.deleteTexture(this.dbgTex);
      if (this.dbgFbo) gl.deleteFramebuffer(this.dbgFbo);
      this.dbgTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.dbgTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.dbgFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.dbgFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.dbgTex, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`浮点 FBO 不完整: ${status}`);
      this.dbgW = w; this.dbgH = h;
    }
    const saved = { yaw: this.view.yaw, pitch: this.view.pitch };
    this.view.yaw = yaw; this.view.pitch = pitch;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.dbgFbo);
    gl.viewport(0, 0, w, h);
    this.applyCommonUniforms(true, w, h);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    const pixels = new Float32Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.view.yaw = saved.yaw; this.view.pitch = saved.pitch;
    return pixels;
  }

  dispose(): void {
    const gl = this.gl;
    if (this.dbgTex) gl.deleteTexture(this.dbgTex);
    if (this.dbgFbo) gl.deleteFramebuffer(this.dbgFbo);
    gl.deleteTexture(this.paintTex);
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
  }
}
