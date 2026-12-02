import type { App } from '../../app';
import { el, sliderRow, badge } from '../dom';
import type { PageController } from '../page';
import { PRESET_META } from '../../core/bottle';
import { radiusAtY } from '../../core/geometry';
import type { BottleParams, ProfileSegment } from '../../core/types';

/** 把一段母线密采样为 (r,y) 点列，便于画对称剖面 */
function sampleSegment(s: ProfileSegment, steps = 28): [number, number][] {
  const pts: [number, number][] = [];
  if (s.kind === 'line') {
    pts.push([s.r0, s.y0], [s.r1, s.y1]);
  } else {
    const lo = Math.min(s.phiMin, s.phiMax), hi = Math.max(s.phiMin, s.phiMax);
    for (let k = 0; k <= steps; k++) {
      const phi = lo + ((hi - lo) * k) / steps;
      pts.push([s.R * Math.sin(phi), s.yc + s.R * Math.cos(phi)]);
    }
  }
  return pts;
}

function profileChain(segs: ProfileSegment[]): [number, number][] {
  const out: [number, number][] = [];
  for (const s of segs) {
    const pts = sampleSegment(s);
    if (out.length && pts.length) {
      const last = out[out.length - 1];
      const first = pts[0];
      if (Math.hypot(last[0] - first[0], last[1] - first[1]) < 1e-6) pts.shift();
    }
    out.push(...pts);
  }
  return out;
}

function drawDiagram(canvas: HTMLCanvasElement, app: App): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const spec = app.state.spec;

  const padL = 64, padR = 30, padT = 26, padB = 40;
  const yMin = spec.outerYMin - 5, yMax = spec.outerYMax + 5;
  const rMax = spec.outerRMax * 1.22;
  const scale = Math.min((W / 2 - padL) / rMax, (H - padT - padB) / (yMax - yMin));
  const cx = W / 2;
  const X = (r: number) => cx + r * scale;
  const Y = (y: number) => padT + (yMax - y) * scale;

  // 背景网格
  ctx.strokeStyle = 'rgba(120,130,140,0.14)';
  ctx.lineWidth = 1;
  for (let y = Math.ceil(yMin / 10) * 10; y <= yMax; y += 10) {
    ctx.beginPath(); ctx.moveTo(padL - 10, Y(y)); ctx.lineTo(W - padR, Y(y)); ctx.stroke();
  }
  // 中心轴
  ctx.strokeStyle = 'rgba(90,107,117,0.55)';
  ctx.setLineDash([6, 5]);
  ctx.beginPath(); ctx.moveTo(cx, padT - 6); ctx.lineTo(cx, H - padB + 8); ctx.stroke();
  ctx.setLineDash([]);

  const outerChain = profileChain(spec.outer);
  const innerChain = profileChain(spec.inner);

  // 玻璃实体填充（外轮廓右链 + 镜像左链闭合）
  ctx.beginPath();
  outerChain.forEach(([r, y], i) => { const x = X(r), yy = Y(y); i ? ctx.lineTo(x, yy) : ctx.moveTo(x, yy); });
  for (let i = outerChain.length - 1; i >= 0; i--) {
    const [r, y] = outerChain[i];
    ctx.lineTo(X(-r), Y(y));
  }
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, padT, 0, H - padB);
  grad.addColorStop(0, 'rgba(126,196,205,0.34)');
  grad.addColorStop(1, 'rgba(70,140,155,0.22)');
  ctx.fillStyle = grad;
  ctx.fill();

  // 外壁描边（对称）
  const strokeChain = (chain: [number, number][], color: string, width: number) => {
    for (const mirror of [1, -1]) {
      ctx.beginPath();
      chain.forEach(([r, y], i) => {
        const x = X(r * mirror), yy = Y(y);
        i ? ctx.lineTo(x, yy) : ctx.moveTo(x, yy);
      });
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.stroke();
    }
  };
  strokeChain(outerChain, '#1f6f78', 3);
  strokeChain(innerChain, '#c2452f', 2.4);

  // 壁厚标注（身体中部 y=0）
  const rOut = radiusAtY(spec.outer, 0);
  const rIn = radiusAtY(spec.inner, 0);
  const ya = Y(0);
  ctx.strokeStyle = '#b98a2f'; ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.moveTo(X(rIn), ya); ctx.lineTo(X(rOut), ya); ctx.stroke();
  for (const x of [X(rIn), X(rOut)]) {
    ctx.beginPath(); ctx.moveTo(x, ya - 5); ctx.lineTo(x, ya + 5); ctx.stroke();
  }
  ctx.fillStyle = '#8a6420';
  ctx.font = '600 15px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`壁厚 ${app.state.params.wallT.toFixed(1)}mm`, X(rOut) + 10, ya + 5);

  // 总高标注
  const yTop = spec.outerYMax, yBot = spec.outerYMin;
  const xDim = W - padR - 6;
  ctx.strokeStyle = 'rgba(90,107,117,0.8)'; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.moveTo(xDim, Y(yTop)); ctx.lineTo(xDim, Y(yBot)); ctx.stroke();
  for (const yy of [Y(yTop), Y(yBot)]) {
    ctx.beginPath(); ctx.moveTo(xDim - 5, yy); ctx.lineTo(xDim + 5, yy); ctx.stroke();
  }
  ctx.save();
  ctx.translate(xDim + 16, (Y(yTop) + Y(yBot)) / 2);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = 'var(--ink-soft)';
  ctx.fillStyle = '#5a6b75';
  ctx.font = '13px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`瓶高 ${(yTop - yBot).toFixed(0)}mm`, 0, 0);
  ctx.restore();

  // 图例
  ctx.font = '13px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#1f6f78';
  ctx.fillText('— 外壁（旋转曲面拼接）', padL - 10, H - 14);
  ctx.fillStyle = '#c2452f';
  ctx.fillText('— 内壁（壁厚各处不同）', padL + 250, H - 14);
  ctx.fillStyle = '#5a6b75';
  ctx.fillText('虚线为瓶轴 Y', padL - 10, 16);
}

export function mountDesignPage(app: App): PageController {
  const root = el('section', { class: 'page', id: 'page-design' });

  const presetWrap = el('div', { class: 'preset-grid' });
  const presetButtons = new Map<string, HTMLButtonElement>();
  (Object.keys(PRESET_META) as BottleParams['preset'][]).forEach((id) => {
    const meta = PRESET_META[id];
    const btn = el('button', {
      class: 'preset-btn', type: 'button', dataset: { preset: id },
      on: { click: () => app.setParams({ preset: id }) },
    }, el('span', { class: 'pn' }, meta.name), el('span', { class: 'pd' }, meta.desc));
    presetButtons.set(id, btn);
    presetWrap.appendChild(btn);
  });

  const sliders: { key: keyof BottleParams; row: ReturnType<typeof sliderRow> }[] = [];
  const addSlider = (cfg: {
    key: keyof BottleParams; label: string; min: number; max: number; step: number; unit?: string;
    format?: (v: number) => string;
  }) => {
    const row = sliderRow({
      label: cfg.label, min: cfg.min, max: cfg.max, step: cfg.step,
      value: app.state.params[cfg.key] as number, unit: cfg.unit, format: cfg.format,
      onChange: (v) => app.setParams({ [cfg.key]: v } as Partial<BottleParams>),
    });
    sliders.push({ key: cfg.key, row });
    return row.root;
  };

  const controlsCard = el('div', { class: 'card' },
    el('h3', null, '瓶型与玻璃参数'),
    el('p', { class: 'card-sub' }, '外形由几段旋转曲面拼成，内壁独立构造，底部与瓶口可额外加厚。'),
    presetWrap,
    el('div', { style: { marginTop: '14px' } },
      addSlider({ key: 'bodyR', label: '瓶身半径', min: 12, max: 40, step: 1, unit: 'mm' }),
      addSlider({ key: 'bodyH', label: '瓶身高度', min: 24, max: 120, step: 2, unit: 'mm' }),
      addSlider({ key: 'bulge', label: '鼓腹程度', min: 0, max: 1, step: 0.05, format: (v) => `${Math.round(v * 100)}%` }),
      addSlider({ key: 'wallT', label: '基础壁厚', min: 0.8, max: 8, step: 0.1, format: (v) => `${v.toFixed(1)} mm` }),
      addSlider({ key: 'bottomExtra', label: '底部加厚', min: 0, max: 6, step: 0.2, format: (v) => `+${v.toFixed(1)} mm` }),
      addSlider({ key: 'mouthExtra', label: '瓶口加厚', min: 0, max: 5, step: 0.2, format: (v) => `+${v.toFixed(1)} mm` }),
      addSlider({ key: 'ior', label: '玻璃折射率', min: 1.25, max: 2.0, step: 0.01, format: (v) => v.toFixed(2) }),
    ),
    el('div', { class: 'btn-row', style: { marginTop: '14px' } },
      el('button', {
        class: 'btn secondary', type: 'button',
        on: {
          click: () => {
            app.setParams({ ...{
              preset: 'cylinder', bodyR: 20, bodyH: 54, bulge: 0.35, wallT: 2.5,
              bottomExtra: 1.6, mouthExtra: 1.2, ior: 1.5,
            } });
          },
        },
      }, '恢复默认参数'),
      el('button', { class: 'btn', type: 'button', on: { click: () => app.navigate('place') } },
        '下一步：放置画稿 →'),
    ),
  );

  const diagramCanvas = el('canvas', { width: 760, height: 580 }) as HTMLCanvasElement;
  const diagramCard = el('div', { class: 'card' },
    el('h3', null, '剖面结构图（单位 mm，左右对称绘制）'),
    el('div', { class: 'diagram-wrap' }, diagramCanvas),
    el('p', { class: 'note', style: { marginTop: '10px' } },
      '视线从正面（垂直剖面方向）穿过外壁、玻璃、内壁，两次折射均按斯涅尔定律计算。壁厚或鼓度改变后，边缘压缩与全反射带会实时变化。'),
  );

  // 自检面板
  const checkBody = el('div', null, el('p', { class: 'note' }, '点击运行，用独立解析解（同心圆柱/球壳几何 + 斯涅尔定律）对照生产光线追踪。'));
  const checkBtn = el('button', { class: 'btn secondary sm', type: 'button', style: { marginTop: '10px' } }, '运行解析精度校验');
  const checkCard = el('div', { class: 'card' },
    el('h3', null, '物理精度自检（验收口径 0.1 mm）'),
    checkBody,
    checkBtn,
  );

  const distortionBox = el('div', { class: 'stat-grid', style: { marginTop: '12px' } });
  const trendCard = el('div', { class: 'card' },
    el('h3', null, '当前瓶型的畸变指标'),
    distortionBox,
    el('p', { class: 'note', style: { marginTop: '10px' } },
      '全反射网格占比随壁厚显著增加；边缘角放大率越大，边上画面压缩越明显。可拖动壁厚与鼓腹滑块观察变化。'),
  );

  root.appendChild(el('div', { class: 'page-head' },
    el('h2', null, '① 瓶型设计'),
    el('p', null, '选择瓶型并调整尺寸、壁厚与折射率。所有几何参数同时驱动逆向映射、Worker 计算与 WebGL2 预览。')));
  const grid = el('div', { class: 'grid-2' },
    el('div', null, controlsCard, checkCard),
    el('div', null, diagramCard, trendCard));
  root.appendChild(grid);

  function renderCheck(): void {
    const r = app.state.selfCheck;
    checkBody.innerHTML = '';
    if (!r) return;
    checkBody.appendChild(el('div', { class: 'btn-row', style: { marginBottom: '10px' } },
      badge(r.pass ? '校验通过：落点误差远小于 0.1 mm' : '校验未通过', r.pass ? 'ok' : 'bad')));
    const table = el('table', { class: 'check-table' },
      el('thead', null, el('tr', null, el('th', null, '基准瓶型'), el('th', { style: { textAlign: 'right' } }, '对照 rays'),
        el('th', { style: { textAlign: 'right' } }, '最大落点误差'), el('th', { style: { textAlign: 'right' } }, 'TIR 判定不一致'))),
      el('tbody', null,
        el('tr', null, el('td', null, '圆柱（R20 / 壁厚2.5 / n1.5）'),
          el('td', { class: 'num' }, String(r.cylinderChecked)),
          el('td', { class: 'num' }, `${r.cylinderMaxErrMm < 1e-6 ? r.cylinderMaxErrMm.toExponential(2) : r.cylinderMaxErrMm.toFixed(4)} mm`),
          el('td', { class: 'num' }, String(r.cylinderTirMismatch))),
        el('tr', null, el('td', null, '球（R22 / 壁厚3.0 / n1.52）'),
          el('td', { class: 'num' }, String(r.sphereChecked)),
          el('td', { class: 'num' }, `${r.sphereMaxErrMm < 1e-6 ? r.sphereMaxErrMm.toExponential(2) : r.sphereMaxErrMm.toFixed(4)} mm`),
          el('td', { class: 'num' }, String(r.sphereTirMismatch))),
      ),
    );
    checkBody.appendChild(table);
  }

  function renderDistortion(): void {
    const d = app.state.distortion;
    distortionBox.innerHTML = '';
    if (!d) return;
    const items: [string, string, 'good' | 'warn' | 'bad' | ''][] = [
      ['边缘角放大率', d.compressionRatio.toFixed(2), d.compressionRatio > 1.6 ? 'warn' : 'good'],
      ['中心 dθ/dα', d.centerScale.toFixed(2), ''],
      ['边缘 dθ/dα', d.edgeScale.toFixed(2), ''],
      ['网格 TIR 占比', `${(d.gridTirFraction * 100).toFixed(1)}%`, d.gridTirFraction > 0.1 ? 'bad' : 'warn'],
      ['有效映射占比', `${(d.gridValidFraction * 100).toFixed(1)}%`, 'good'],
    ];
    for (const [k, v, tone] of items) {
      distortionBox.appendChild(el('div', { class: 'stat' },
        el('span', { class: 'k' }, k),
        el('span', { class: `v ${tone}` }, v)));
    }
  }

  checkBtn.addEventListener('click', () => app.runSelfCheck());

  const unsubscribe = app.subscribe(() => {
    // 同步预设按钮与滑块位置（外部恢复默认等）
    for (const [id, btn] of presetButtons) btn.classList.toggle('active', app.state.params.preset === id);
    for (const s of sliders) {
      const input = s.row.input;
      const v = app.state.params[s.key] as number;
      if (Number(input.value) !== v) input.value = String(v);
    }
    drawDiagram(diagramCanvas, app);
    renderCheck();
    renderDistortion();
  });

  // 首次绘制
  for (const [id, btn] of presetButtons) btn.classList.toggle('active', app.state.params.preset === id);
  drawDiagram(diagramCanvas, app);
  renderDistortion();

  return {
    root,
    destroy: () => unsubscribe(),
  };
}
