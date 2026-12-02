import type { App, ReverseJob } from '../../app';
import { el, badge } from '../dom';
import type { PageController } from '../page';
import { forwardRenderImage } from '../../core/warp';
import { composeArtwork, composeArtworkData } from '../artwork';
import { toast } from '../toast';

function downloadCanvas(canvas: HTMLCanvasElement, filename: string): void {
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** 把 mask 画成带斜纹的叠加层（TIR 红纹，未覆盖浅灰） */
function drawMaskOverlay(canvas: HTMLCanvasElement, job: ReverseJob): void {
  const { width: W, height: H, mask } = job;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const m = mask[y * W + x];
      const o = (y * W + x) * 4;
      if (m === 1) {
        const hatch = ((x + y) % 26) < 9;
        img.data[o] = 214; img.data[o + 1] = 52; img.data[o + 2] = 40;
        img.data[o + 3] = hatch ? 210 : 96;
      } else if (m === 2) {
        img.data[o] = 120; img.data[o + 1] = 128; img.data[o + 2] = 132;
        img.data[o + 3] = 34;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

function drawMaskLegendCanvas(job: ReverseJob): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = job.width; c.height = job.height;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(job.width, job.height);
  for (let i = 0; i < job.width * job.height; i++) {
    const m = job.mask[i], o = i * 4;
    if (m === 0) { img.data[o] = 74; img.data[o + 1] = 176; img.data[o + 2] = 122; }
    else if (m === 1) { img.data[o] = 214; img.data[o + 1] = 52; img.data[o + 2] = 40; }
    else { img.data[o] = 206; img.data[o + 1] = 206; img.data[o + 2] = 206; }
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export function mountReversePage(app: App): PageController {
  const root = el('section', { class: 'page', id: 'page-reverse' });

  const staleBox = el('div');
  const actionCard = el('div', { class: 'card' });
  const statsBox = el('div');
  const compareBox = el('div');

  // 图表区
  const chartCanvas = el('canvas', { class: 'base' }) as HTMLCanvasElement;
  const maskCanvas = el('canvas', { class: 'chart-mask-canvas' }) as HTMLCanvasElement;
  const chartWrap = el('div', { class: 'chart-canvas-wrap canvas-frame' }, chartCanvas, maskCanvas);
  const maskToggle = el('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  maskToggle.addEventListener('change', () => { maskCanvas.style.display = maskToggle.checked ? 'block' : 'none'; });

  const chartCard = el('div', { class: 'card' },
    el('h3', null, '内壁反画稿（展开图 · 第 0 行=瓶口，水平中央=正面）'),
    chartWrap,
    el('div', { class: 'toggle-row' },
      el('label', { class: 'toggle' }, maskToggle, '叠加全反射禁画带 / 视野外区域'),
    ),
    el('div', { class: 'btn-row' },
      el('button', {
        class: 'btn secondary sm', type: 'button',
        on: { click: () => { const j = app.state.reverse; if (j) downloadCanvas(chartCanvas, `inner-chart-${j.width}px.png`); else toast('请先执行反推'); } },
      }, '下载反画稿 PNG'),
      el('button', {
        class: 'btn ghost sm', type: 'button',
        on: { click: () => { const j = app.state.reverse; if (j) downloadCanvas(drawMaskLegendCanvas(j), `tir-mask-${j.width}px.png`); else toast('请先执行反推'); } },
      }, '下载禁画区蒙版 PNG'),
      el('button', {
        class: 'btn ghost sm', type: 'button',
        on: { click: () => { if (app.state.reverse) renderCompare(true); else toast('请先执行反推'); } },
      }, '重新生成正向对照'),
    ),
  );

  const guideCard = el('div', { class: 'card' },
    el('h3', null, '怎么读这张图'),
    el('ul', { class: 'note', style: { paddingLeft: '18px', margin: '0' } },
      el('li', null, '横轴绕瓶一周：图面正中央对应正面（观察者一侧），左右两端在瓶背接缝。'),
      el('li', null, '纵轴是瓶高：上边是瓶口，下边是瓶底。'),
      el('li', null, '红色斜纹是正面视线发生全反射的区域（瓶口、瓶肩、瓶边掠射处），那里看不到内壁的画，不要下笔。'),
      el('li', null, '灰色是当前正面相机视野未覆盖的背面与轮廓外区域，转到侧面/背面预览时会用到。'),
      el('li', null, '反推已把“隔着玻璃看到的变形”提前倒过来：把这张图照搬到内壁，正面看就是你放置的画稿。'),
    ),
  );

  const metricCard = el('div', { class: 'card' }, el('h3', null, '往返一致性自检'));

  const rightCol = el('div', null, guideCard, metricCard);
  const leftCol = el('div', null, chartCard, compareBox);

  root.appendChild(el('div', { class: 'page-head' },
    el('h2', null, '③ 内壁反画稿'),
    el('p', null, '在 Web Worker 中对 2000×2000 画稿做双界面折射逆向映射，输出内壁展开图、全反射蒙版与往返误差。')));
  root.appendChild(staleBox);
  root.appendChild(actionCard);
  root.appendChild(statsBox);
  root.appendChild(el('div', { class: 'chart-grid' }, leftCol, rightCol));

  // ---------- 动作区渲染 ----------
  function renderAction(): void {
    actionCard.innerHTML = '';
    const busy = app.state.reverseBusy;
    const job = app.state.reverse;
    const btn = el('button', {
      class: 'btn big', type: 'button', disabled: busy,
      on: {
        click: async () => {
          try { await app.runReverse(); }
          catch (e) { toast(`反推失败：${(e as Error).message}`, 'error', 5000); }
        },
      },
    }, busy ? '正在反推…（Web Worker 计算中）' : job ? '重新反推（2000×2000）' : '开始反推内壁画稿（2000×2000）');
    actionCard.appendChild(btn);
    if (busy) {
      actionCard.appendChild(el('div', { class: 'progress' }, el('div', { class: 'progress-bar' })));
      actionCard.appendChild(el('div', { class: 'phase-text' }, app.state.progressPhase || '计算中…'));
    }
    if (app.state.reverseError) {
      actionCard.appendChild(el('div', { class: 'alert alert-bad', style: { marginTop: '12px' } }, `错误：${app.state.reverseError}`));
    }
    const stale = app.reverseStale();
    staleBox.innerHTML = '';
    if (job && stale) {
      staleBox.appendChild(el('div', { class: 'alert alert-warn' },
        el('span', null, '瓶型参数或画稿已修改，当前图表对应旧参数。'),
        el('button', {
          class: 'btn sm', type: 'button',
          on: { click: async () => { try { await app.runReverse(); } catch (e) { toast((e as Error).message, 'error'); } } },
        }, '用当前设置重新反推')));
    }
  }

  function renderStats(): void {
    statsBox.innerHTML = '';
    const job = app.state.reverse;
    if (!job) return;
    const s = job.stats;
    const rt = s.roundtrip;
    const msOk = s.totalMs < 3000;
    const diffOk = rt ? rt.meanPixelDiff < 1 : false;
    const grid = el('div', { class: 'card' },
      el('h3', null, '反推结果指标'),
      el('div', { class: 'stat-grid' },
        stat('反推耗时', s.totalMs.toFixed(0), 'ms', msOk ? 'good' : 'bad', '/ 预算 3000'),
        stat('前向网格', s.gridMs.toFixed(0), 'ms', '', `${(641 * 641).toLocaleString()} 条视线`),
        stat('图表光栅', s.warpMs.toFixed(0), 'ms', ''),
        stat('有效映射像素', s.mappedTexels.toLocaleString(), '', 'good', `${(s.mappedFraction * 100).toFixed(1)}%`),
        stat('全反射像素', s.tirTexels.toLocaleString(), '', 'warn', `${(s.tirFraction * 100).toFixed(1)}%`),
        stat('视野外像素', s.unmappedTexels.toLocaleString(), '', ''),
        stat('边缘角放大率', s.compressionRatio.toFixed(2), '×', s.compressionRatio > 1.5 ? 'warn' : 'good'),
        rt ? stat('往返平均像素差', rt.meanPixelDiff.toFixed(3), ' /255', diffOk ? 'good' : 'bad', `阈值 < 1（${rt.width}px 校验）`)
           : stat('往返校验', '—', '', ''),
      ),
      el('div', { class: 'btn-row', style: { marginTop: '14px' } },
        badge(msOk ? `性能达标 ${s.totalMs.toFixed(0)}ms < 3000ms` : '耗时超预算', msOk ? 'ok' : 'bad'),
        rt ? badge(diffOk ? `往返一致：平均差 ${rt.meanPixelDiff.toFixed(3)} < 1` : `往返差 ${rt.meanPixelDiff.toFixed(2)} 偏大`, diffOk ? 'ok' : 'warn') : null,
        badge(`TIR 区域 ${(s.tirFraction * 100).toFixed(1)}% 已全部蒙版标出`, 'info'),
        el('button', { class: 'btn', type: 'button', on: { click: () => app.navigate('preview') } }, '去转瓶预览 →'),
      ),
    );
    statsBox.appendChild(grid);

    // 指标卡内容
    metricCard.innerHTML = '';
    metricCard.appendChild(el('h3', null, '往返一致性自检'));
    if (rt) {
      metricCard.appendChild(el('p', { class: 'note' },
        `把反推图表用同一套折射模型正向渲染 ${rt.width}×${rt.height} 像素，与原画稿逐像素比较：共 ${rt.comparedPixels.toLocaleString()} 个有效像素。`));
      const table = el('table', { class: 'check-table' },
        el('tbody', null,
          kvRow('平均每通道绝对差', `${rt.meanAbsDiff.toFixed(3)} / 255`),
          kvRow('每像素 RGB 平均差', `${rt.meanPixelDiff.toFixed(3)}（要求 ≤ 1）`),
          kvRow('最大单点差', rt.maxAbsDiff.toFixed(1)),
          kvRow('校验耗时', `${(s.verifyMs ?? 0).toFixed(0)} ms`),
        ));
      metricCard.appendChild(table);
      metricCard.appendChild(el('div', { style: { marginTop: '10px' } },
        badge(diffOk ? '达标：反推稿正向渲染可还原画稿' : '未达标，可提高网格密度重算', diffOk ? 'ok' : 'bad')));
    } else {
      metricCard.appendChild(el('p', { class: 'note' }, '本次任务未附带校验。'));
    }
  }

  function stat(k: string, v: string, unit: string, tone: '' | 'good' | 'warn' | 'bad', sub?: string): HTMLElement {
    return el('div', { class: 'stat' },
      el('span', { class: 'k' }, k),
      el('span', { class: `v ${tone}` }, v, unit ? el('span', { class: 'u' }, ` ${unit}`) : null),
      sub ? el('span', { class: 'k', style: { marginTop: '2px' } }, sub) : null);
  }
  function kvRow(k: string, v: string): HTMLElement {
    return el('tr', null, el('td', null, k), el('td', { class: 'num' }, v));
  }

  // ---------- 图表与对照图 ----------
  function renderChart(): void {
    const job = app.state.reverse;
    if (!job) {
      chartCanvas.width = 640; chartCanvas.height = 640;
      const ctx = chartCanvas.getContext('2d')!;
      ctx.fillStyle = '#f1e8d6'; ctx.fillRect(0, 0, 640, 640);
      ctx.fillStyle = '#8a7f68'; ctx.font = '20px "Microsoft YaHei", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('反推完成后，内壁展开图显示在这里', 320, 320);
      maskCanvas.width = 640; maskCanvas.height = 640;
      maskCanvas.getContext('2d')!.clearRect(0, 0, 640, 640);
      return;
    }
    chartCanvas.width = job.width; chartCanvas.height = job.height;
    const ctx = chartCanvas.getContext('2d')!;
    ctx.putImageData(new ImageData(job.chart, job.width, job.height), 0, 0);
    drawMaskOverlay(maskCanvas, job);
    maskCanvas.style.display = maskToggle.checked ? 'block' : 'none';
    renderCompare(false);
  }

  function renderCompare(interactive: boolean): void {
    const job = app.state.reverse;
    if (!job) return;
    compareBox.innerHTML = '';
    const M = 640;
    const original = composeArtwork(M, app.state.placement);
    // 与 Worker 输入同一份 2000² 合成画稿
    const artData = composeArtworkData(job.artSize, app.state.placement).data;
    const t0 = performance.now();
    const render = forwardRenderImage({
      artWidth: job.artSize, artHeight: job.artSize,
      artData,
      spec: app.state.spec, camera: app.state.camera,
      chartWidth: job.width, chartHeight: job.height,
    }, job.chart, job.width, job.height, M);
    const ms = performance.now() - t0;

    const artC = el('canvas', { width: M, height: M }) as HTMLCanvasElement;
    artC.getContext('2d')!.drawImage(original, 0, 0);
    const renC = el('canvas', { width: M, height: M }) as HTMLCanvasElement;
    renC.getContext('2d')!.putImageData(new ImageData(render, M, M), 0, 0);
    const pair = el('div', { class: 'grid-2-wide', style: { gap: '12px' } },
      el('div', null, el('p', { class: 'note', style: { textAlign: 'center' } }, '原画稿（放置页合成）'),
        el('div', { class: 'canvas-frame' }, artC)),
      el('div', null, el('p', { class: 'note', style: { textAlign: 'center' } }, '反推图表正向渲染（同折射模型）'),
        el('div', { class: 'canvas-frame' }, renC)));
    const card = el('div', { class: 'card' },
      el('h3', null, '正向渲染对照'),
      pair,
      el('p', { class: 'note', style: { marginTop: '8px' } },
        `渲染 ${M}×${M} 用时 ${ms.toFixed(0)}ms；灰色为瓶外，红色为 TIR 区。该对照与 Worker 内 ${job.stats.roundtrip?.width ?? 800}px 往返指标同口径。`));
    compareBox.appendChild(card);
    if (interactive) toast('对照图已重新生成');
  }

  const unsubscribe = app.subscribe(() => {
    renderAction();
    renderStats();
    // 仅在 job 引用变化时重绘图表（busy 状态变化也会触发，但 job 不变则跳过）
    const job = app.state.reverse;
    if (job && job !== lastJob) { lastJob = job; renderChart(); }
    if (!job && lastJob) { lastJob = null; renderChart(); }
  });
  let lastJob: ReverseJob | null = null;

  renderAction();
  renderStats();
  renderChart();

  return { root, destroy: () => unsubscribe() };
}
