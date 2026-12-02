import type { App } from '../../app';
import { el } from '../dom';
import type { PageController } from '../page';
import { BottleRenderer, DEFAULT_VIEW } from '../../gl/BottleRenderer';
import { runReverseMap } from '../../core/warp';
import { createSampleArtwork } from '../../core/sampleArt';
import { toast } from '../toast';

export function mountPreviewPage(app: App): PageController {
  const root = el('section', { class: 'page', id: 'page-preview' });

  const canvas = el('canvas', { class: 'gl' }) as HTMLCanvasElement;
  const fpsEl = el('span', { class: 'fps-good' }, '-- FPS');
  const qualityEl = el('span', null, '画质 100%');
  const chartEl = el('span', null, '图表：—');
  const yawEl = el('b', null, '0°');
  const pitchEl = el('b', null, '0°');
  const zoomEl = el('b', null, '1.00×');

  const hudTl = el('div', { class: 'hud hud-tl' },
    el('span', null, '帧率 ', fpsEl),
    qualityEl,
    chartEl);
  const hudTr = el('div', { class: 'hud hud-tr' },
    `偏航 `, yawEl, `　俯仰 `, pitchEl, `　变焦 `, zoomEl);
  const hudBl = el('div', { class: 'hud hud-bl' },
    el('span', null, '🖱️ 拖动旋转瓶体 · 滚轮缩放 · 红色斜纹为全反射禁画区'),
    el('span', { class: 'btn-row', style: { gap: '8px' } },
      el('button', { type: 'button', id: 'pv-reset' }, '重置视角'),
      el('button', { type: 'button', id: 'pv-shot' }, '截图 PNG')));

  const stage = el('div', { class: 'preview-stage' }, canvas, hudTl, hudTr, hudBl);

  // 右侧控制面板
  const autoChk = el('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const maskChk = el('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const effectsChk = el('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const panel = el('div', { class: 'preview-side' },
    el('div', { class: 'card' },
      el('h3', null, '视角与渲染'),
      el('div', { class: 'toggle-row', style: { flexDirection: 'column', gap: '10px' } },
        el('label', { class: 'toggle' }, autoChk, '自动缓慢转瓶'),
        el('label', { class: 'toggle' }, maskChk, '标注全反射区域（红斜纹）'),
        el('label', { class: 'toggle' }, effectsChk, '叠加玻璃反光与外壁高光'),
      ),
      el('div', { class: 'btn-row', style: { marginTop: '14px' } },
        el('button', {
          class: 'btn secondary sm', type: 'button',
          on: { click: () => renderer?.setView({ yaw: 0, pitch: 0, fovMul: 1 }) },
        }, '重置视角'),
        el('button', {
          class: 'btn ghost sm', type: 'button',
          on: {
            click: () => {
              if (!renderer) return;
              try {
                const url = renderer.screenshotDataUrl();
                const a = document.createElement('a');
                a.href = url; a.download = 'snuff-bottle-preview.png'; a.click();
                toast('预览截图已保存');
              } catch (e) { toast(`截图失败：${(e as Error).message}`, 'error'); }
            },
          },
        }, '截图'),
      ),
    ),
    el('div', { class: 'card' },
      el('h3', null, '当前视角读数'),
      el('div', { class: 'kv' }, el('span', null, '偏航角 Yaw'), yawEl),
      el('div', { class: 'kv' }, el('span', null, '俯仰角 Pitch'), pitchEl),
      el('div', { class: 'kv' }, el('span', null, '视场缩放'), zoomEl),
      el('div', { class: 'kv' }, el('span', null, '玻璃折射率'), el('b', null, app.state.params.ior.toFixed(2))),
      el('div', { class: 'kv' }, el('span', null, '壁厚'), el('b', null, `${app.state.params.wallT.toFixed(1)} mm`)),
    ),
    el('div', { class: 'card' },
      el('h3', null, '渲染说明'),
      el('p', { class: 'note' }, '片元着色器对每条像素视线执行与 CPU 验收同式的双界面折射：外壁空气→玻璃、内壁玻璃→空腔，落点采样反推图表；TIR 像素显示内反射并叠加红色斜纹。转动为连续角度，无离散切换。'),
      el('p', { class: 'note', style: { marginTop: '8px' } }, '帧率低于 50 时会自动降低渲染分辨率以保持流畅。')));

  root.appendChild(el('div', { class: 'page-head' },
    el('h2', null, '④ 转瓶预览'),
    el('p', null, 'WebGL2 光线追踪实时折射。拖动瓶子从各个角度查看内壁画效果，观察瓶口、瓶肩的全反射带如何随角度变化。')));
  root.appendChild(el('div', { class: 'preview-layout' }, stage, panel));

  let renderer: BottleRenderer | null = null;
  let running = false;
  let raf = 0;
  let lastT = 0;
  let fpsEma = 60;
  let hudTimer = 0;
  let qualityWindowStart = 0;
  let qualityFrames = 0;

  // ---------- 交互 ----------
  let dragging = false;
  let startX = 0, startY = 0, startYaw = 0, startPitch = 0;
  stage.addEventListener('pointerdown', (e) => {
    if (!renderer) return;
    dragging = true;
    stage.classList.add('dragging');
    stage.setPointerCapture(e.pointerId);
    startX = e.clientX; startY = e.clientY;
    const v = renderer.getView();
    startYaw = v.yaw; startPitch = v.pitch;
  });
  stage.addEventListener('pointermove', (e) => {
    if (!dragging || !renderer) return;
    const v = renderer.getView();
    const yaw = startYaw + (e.clientX - startX) * 0.008;
    const pitch = Math.max(-0.85, Math.min(0.85, startPitch + (e.clientY - startY) * 0.006));
    renderer.setView({ yaw, pitch });
  });
  const endDrag = (e: PointerEvent) => {
    dragging = false;
    stage.classList.remove('dragging');
    try { stage.releasePointerCapture(e.pointerId); } catch { /* noop */ }
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('wheel', (e) => {
    if (!renderer) return;
    e.preventDefault();
    const v = renderer.getView();
    const fovMul = Math.max(0.55, Math.min(1.9, v.fovMul * Math.exp(e.deltaY * 0.0012)));
    renderer.setView({ fovMul });
  }, { passive: false });

  autoChk.addEventListener('change', () => { /* 循环里读 checked */ });
  maskChk.addEventListener('change', () => renderer?.setView({ showMask: maskChk.checked }));
  effectsChk.addEventListener('change', () => renderer?.setView({ showEffects: effectsChk.checked }));

  // ---------- 图表同步 ----------
  let defaultChartSig = '';
  let defaultChart: { chart: Uint8ClampedArray; w: number; h: number } | null = null;
  let defaultGenToken = 0;

  function ensureDefaultChart(): void {
    const sig = app.specSignature();
    if (defaultChart && defaultChartSig === sig) {
      if (renderer) renderer.uploadPaint(defaultChart.chart, defaultChart.w, defaultChart.h);
      chartEl.textContent = '图表：内置示例（1200²）';
      return;
    }
    const token = ++defaultGenToken;
    chartEl.textContent = '图表：正在生成示例…';
    window.setTimeout(() => {
      if (token !== defaultGenToken) return;
      try {
        const S = 1200;
        const art = createSampleArtwork(S);
        const res = runReverseMap({
          artWidth: S, artHeight: S, artData: art,
          spec: app.state.spec, camera: app.state.camera,
          chartWidth: S, chartHeight: S, gridK: 320,
        });
        defaultChart = { chart: res.chart, w: S, h: S };
        defaultChartSig = sig;
        renderer?.uploadPaint(res.chart, S, S);
        chartEl.textContent = '图表：内置示例（1200²，可在第③页跑 2000²）';
      } catch (e) {
        chartEl.textContent = '示例图表生成失败';
        toast(`示例图表失败：${(e as Error).message}`, 'error');
      }
    }, 60);
  }

  function syncFromApp(): void {
    if (!renderer) return;
    renderer.setSpec(app.state.spec, app.state.camera.distance, app.state.camera.fovK);
    const job = app.state.reverse;
    if (job) {
      renderer.uploadPaint(job.chart, job.width, job.height);
      chartEl.textContent = `图表：反推稿 ${job.width}²（${job.stats.totalMs.toFixed(0)}ms）`;
    } else {
      ensureDefaultChart();
    }
    // 折射率/壁厚读数同步
    const cards = panel.querySelectorAll('.kv b');
    if (cards[0]) cards[0].textContent = app.state.params.ior.toFixed(2);
    if (cards[1]) cards[1].textContent = `${app.state.params.wallT.toFixed(1)} mm`;
  }

  const unsubscribe = app.subscribe(() => {
    if (renderer) syncFromApp();
  });

  // ---------- 渲染循环 ----------
  function loop(t: number): void {
    if (!running || !renderer) return;
    const dt = Math.min(0.05, lastT ? (t - lastT) / 1000 : 0.016);
    lastT = t;
    if (autoChk.checked && !dragging) {
      const v = renderer.getView();
      renderer.setView({ yaw: v.yaw + dt * 0.4 });
    }
    renderer.render();

    const instFps = 1 / Math.max(1e-4, dt);
    fpsEma = fpsEma * 0.92 + instFps * 0.08;
    app.setFps(fpsEma);
    hudTimer += dt;
    qualityFrames++;
    if (!qualityWindowStart) qualityWindowStart = t;
    if (t - qualityWindowStart > 2000) {
      const avg = (qualityFrames * 1000) / (t - qualityWindowStart);
      if (avg < 48 && renderer.getView().quality > 0.65) {
        const q = Math.max(0.65, renderer.getView().quality - 0.15);
        renderer.setView({ quality: q });
        toast(`帧率偏低，渲染分辨率降到 ${Math.round(q * 100)}%`, 'info', 1800);
      }
      qualityWindowStart = t; qualityFrames = 0;
    }
    if (hudTimer > 0.25) {
      hudTimer = 0;
      const fps = Math.round(fpsEma);
      fpsEl.textContent = `${fps} FPS`;
      fpsEl.className = `fps-${fps >= 55 ? 'good' : fps >= 35 ? 'mid' : 'bad'}`;
      const v = renderer.getView();
      yawEl.textContent = `${((v.yaw * 180) / Math.PI % 360).toFixed(0)}°`;
      pitchEl.textContent = `${((v.pitch * 180) / Math.PI).toFixed(0)}°`;
      zoomEl.textContent = `${v.fovMul.toFixed(2)}×`;
      qualityEl.textContent = `画质 ${Math.round(v.quality * 100)}%`;
    }
    raf = requestAnimationFrame(loop);
  }

  return {
    root,
    show() {
      if (!renderer) {
        try {
          renderer = new BottleRenderer(canvas);
          app.renderer = renderer;
          renderer.setView({ ...DEFAULT_VIEW, showMask: maskChk.checked, showEffects: effectsChk.checked });
        } catch (e) {
          toast(`WebGL2 初始化失败：${(e as Error).message}`, 'error', 6000);
          return;
        }
      }
      renderer.resize();
      syncFromApp();
      if (running) return;
      running = true;
      lastT = 0;
      qualityWindowStart = 0; qualityFrames = 0;
      raf = requestAnimationFrame(loop);
    },
    hide() {
      running = false;
      cancelAnimationFrame(raf);
    },
    destroy() {
      running = false;
      cancelAnimationFrame(raf);
      unsubscribe();
      renderer?.dispose();
      if (app.renderer === renderer) app.renderer = null;
    },
  };
}
