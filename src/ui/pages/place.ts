import type { App } from '../../app';
import { el, sliderRow } from '../dom';
import type { PageController } from '../page';
import { composeArtwork } from '../artwork';
import { computeViewMask } from '../../core/warp';
import { toast } from '../toast';
import type { FitMode } from '../artwork';

const PREVIEW_SIZE = 760;
const MASK_RES = 420;

export function mountPlacePage(app: App): PageController {
  const root = el('section', { class: 'page', id: 'page-place' });

  // ---------- 预览画布 ----------
  const canvas = el('canvas', { width: PREVIEW_SIZE, height: PREVIEW_SIZE }) as HTMLCanvasElement;
  const frame = el('div', { class: 'canvas-frame fill', style: { maxWidth: '720px', margin: '0 auto' } }, canvas);
  const legend = el('div', { class: 'legend' },
    el('span', null, el('i', { class: 'lg-ok' }), '正面可见内壁（画稿有效区）'),
    el('span', null, el('i', { class: 'lg-tir' }), '全反射禁画带'),
    el('span', null, el('i', { class: 'lg-out' }), '瓶外 / 正面视野未覆盖'));
  const guideStats = el('p', { class: 'note', style: { textAlign: 'center', marginTop: '8px' } });

  // 蒙版缓存（只随瓶型变化重算）
  const maskCache: { sig: string; overlay: HTMLCanvasElement; valid: number; tir: number } = {
    sig: '', overlay: document.createElement('canvas'), valid: 0, tir: 0,
  };

  function buildMaskOverlay(): void {
    const sig = app.specSignature();
    if (maskCache.sig === sig) return;
    const mask = computeViewMask(app.state.spec, app.state.camera, MASK_RES, MASK_RES);
    const ov = document.createElement('canvas');
    ov.width = MASK_RES; ov.height = MASK_RES;
    const octx = ov.getContext('2d')!;
    const img = octx.createImageData(MASK_RES, MASK_RES);
    let valid = 0, tir = 0;
    for (let i = 0; i < MASK_RES * MASK_RES; i++) {
      const m = mask[i], o = i * 4;
      if (m === 1) { valid++; img.data[o] = 34; img.data[o + 1] = 130; img.data[o + 2] = 98; img.data[o + 3] = 70; }
      else if (m === 2) { tir++; img.data[o] = 220; img.data[o + 1] = 52; img.data[o + 2] = 40; img.data[o + 3] = 130; }
    }
    octx.putImageData(img, 0, 0);
    maskCache.sig = sig; maskCache.overlay = ov;
    maskCache.valid = valid / (MASK_RES * MASK_RES);
    maskCache.tir = tir / (MASK_RES * MASK_RES);
  }

  function redraw(): void {
    const ctx = canvas.getContext('2d')!;
    const composed = composeArtwork(PREVIEW_SIZE, app.state.placement);
    ctx.clearRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    ctx.drawImage(composed, 0, 0);
    buildMaskOverlay();
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(maskCache.overlay, 0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    ctx.restore();
    guideStats.textContent =
      `当前瓶型正面视野：有效画区约 ${(maskCache.valid * 100).toFixed(0)}%，全反射带约 ${(maskCache.tir * 100).toFixed(1)}%（红色区域不要安排关键画面）`;
  }

  // ---------- 上传 ----------
  const fileInput = el('input', { type: 'file', accept: 'image/*', style: { display: 'none' } }) as HTMLInputElement;
  const dropzone = el('div', { class: 'dropzone', tabindex: '0' },
    el('div', { class: 'dz-icon' }, '🖼️'),
    el('div', { class: 'dz-title' }, '点击选择画稿，或把图片拖到这里'),
    el('div', { class: 'dz-hint' }, '支持 PNG / JPG / WebP；建议 2000×2000 以上。也可直接用内置山水稿。'));
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) loadFile(f);
    fileInput.value = '';
  });
  ['dragover', 'dragenter'].forEach((ev) => dropzone.addEventListener(ev, (e) => {
    e.preventDefault(); dropzone.classList.add('drag');
  }));
  ['dragleave', 'drop'].forEach((ev) => dropzone.addEventListener(ev, (e) => {
    e.preventDefault(); dropzone.classList.remove('drag');
  }));
  dropzone.addEventListener('drop', (e) => {
    const f = (e as DragEvent).dataTransfer?.files?.[0];
    if (f && f.type.startsWith('image/')) loadFile(f);
    else toast('请拖入图片文件', 'error');
  });

  function loadFile(file: File): void {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      app.setPlacement({
        source: img, sourceName: file.name,
        sourceWidth: img.naturalWidth, sourceHeight: img.naturalHeight,
        fit: 'contain', scale: 1, rotation: 0, offsetX: 0, offsetY: 0,
      });
      URL.revokeObjectURL(url);
      toast(`已载入画稿：${file.name}`);
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast('图片加载失败', 'error'); };
    img.src = url;
  }

  const fileMeta = el('div', { class: 'file-meta' });

  // ---------- 变换控件 ----------
  const fitSelect = el('select', { 'aria-label': '适配方式' },
    el('option', { value: 'contain' }, '完整显示（contain）'),
    el('option', { value: 'cover' }, '填满裁切（cover）'),
    el('option', { value: 'fill' }, '拉伸铺满（fill）')) as HTMLSelectElement;
  fitSelect.value = app.state.placement.fit;
  fitSelect.addEventListener('change', () => app.setPlacement({ fit: fitSelect.value as FitMode }));

  const scaleRow = sliderRow({
    label: '缩放', min: 0.3, max: 3, step: 0.01, value: app.state.placement.scale,
    format: (v) => `${v.toFixed(2)}×`, onChange: (v) => app.setPlacement({ scale: v }),
  });
  const rotRow = sliderRow({
    label: '旋转', min: -180, max: 180, step: 1, value: app.state.placement.rotation,
    format: (v) => `${v}°`, onChange: (v) => app.setPlacement({ rotation: v }),
  });
  const oxRow = sliderRow({
    label: '水平位移', min: -0.5, max: 0.5, step: 0.01, value: app.state.placement.offsetX,
    format: (v) => v.toFixed(2), onChange: (v) => app.setPlacement({ offsetX: v }),
  });
  const oyRow = sliderRow({
    label: '垂直位移', min: -0.5, max: 0.5, step: 0.01, value: app.state.placement.offsetY,
    format: (v) => v.toFixed(2), onChange: (v) => app.setPlacement({ offsetY: v }),
  });

  const controlsCard = el('div', { class: 'card' },
    el('h3', null, '画稿放置与构图'),
    dropzone, fileInput, fileMeta,
    el('div', { style: { marginTop: '14px' } },
      el('label', { class: 'note', style: { display: 'block', marginBottom: '6px' } }, '适配方式'),
      fitSelect,
      scaleRow.root, rotRow.root, oxRow.root, oyRow.root,
      el('div', { class: 'btn-row', style: { marginTop: '12px' } },
        el('button', {
          class: 'btn ghost sm', type: 'button',
          on: { click: () => app.setPlacement({ scale: 1, rotation: 0, offsetX: 0, offsetY: 0, fit: 'contain' }) },
        }, '重置变换'),
        el('button', {
          class: 'btn ghost sm', type: 'button',
          on: {
            click: () => app.setPlacement({
              source: null, sourceName: '内置山水稿', sourceWidth: 2000, sourceHeight: 2000,
              fit: 'contain', scale: 1, rotation: 0, offsetX: 0, offsetY: 0,
            }),
          },
        }, '用内置山水稿'),
      ),
    ),
    el('div', { class: 'btn-row', style: { marginTop: '16px' } },
      el('button', { class: 'btn secondary', type: 'button', on: { click: () => app.navigate('design') } }, '← 瓶型设计'),
      el('button', {
        class: 'btn', type: 'button',
        on: {
          click: async () => {
            try { await app.runReverse(); app.navigate('reverse'); }
            catch (e) { toast(`反推失败：${(e as Error).message}`, 'error'); }
          },
        },
      }, '立即反推内壁稿 →'),
    ),
  );

  const previewCard = el('div', { class: 'card' },
    el('h3', null, '放置预览（叠加瓶型视野引导）'),
    frame, legend, guideStats,
    el('p', { class: 'note', style: { marginTop: '12px' } },
      '红色斜带对应瓶口、瓶肩与瓶边视线掠射时的全反射区，那里看不到内壁的画。构图时把人物、山水主体放在绿色有效区内。'));

  root.appendChild(el('div', { class: 'page-head' },
    el('h2', null, '② 画稿放置'),
    el('p', null, '画稿就是你希望从正面隔着玻璃看到的画面。调整它在方形视窗中的位置，绿色区域是会落到内壁上的部分。')));
  root.appendChild(el('div', { class: 'grid-2' }, controlsCard, previewCard));

  function syncMeta(): void {
    const p = app.state.placement;
    fileMeta.textContent = `当前画稿：${p.sourceName}（${p.sourceWidth}×${p.sourceHeight}）`;
    fitSelect.value = p.fit;
    for (const [row, val] of [[scaleRow, p.scale], [rotRow, p.rotation], [oxRow, p.offsetX], [oyRow, p.offsetY]] as const) {
      if (Number(row.input.value) !== val) row.input.value = String(val);
    }
  }

  const unsubscribe = app.subscribe(() => { syncMeta(); redraw(); });
  syncMeta();
  redraw();

  return { root, destroy: () => unsubscribe() };
}
