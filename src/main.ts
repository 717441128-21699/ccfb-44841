// 应用入口：组装顶栏导航与四个页面，接管路由，暴露浏览器自动化调试接口。
import './styles.css';
import { App, PAGES, type PageId } from './app';
import { el } from './ui/dom';
import { mountDesignPage } from './ui/pages/design';
import { mountPlacePage } from './ui/pages/place';
import { mountReversePage } from './ui/pages/reverse';
import { mountPreviewPage } from './ui/pages/preview';
import type { PageController } from './ui/page';

const app = new App();

const appEl = document.getElementById('app');
if (!appEl) throw new Error('#app 根节点缺失');
appEl.innerHTML = '';

const brand = el('div', { class: 'brand' },
  el('div', { class: 'brand-mark', 'aria-hidden': 'true' }),
  el('div', null,
    el('h1', null, '内画鼻烟壶 · 折射反画稿工作台'),
    el('p', null, '双界面斯涅尔折射 · 内壁逆向映射 · WebGL2 转瓶预览')));

const nav = el('nav', { class: 'nav', 'aria-label': '页面导航' });
const navButtons = new Map<PageId, HTMLButtonElement>();
for (const p of PAGES) {
  const btn = el('button', {
    class: 'nav-btn', type: 'button',
    on: { click: () => app.navigate(p.id) },
  }, el('span', { class: 'nav-idx' }, p.index), p.title) as HTMLButtonElement;
  navButtons.set(p.id, btn);
  nav.appendChild(btn);
}

const statusChip = el('div', { class: 'topbar-status' },
  el('span', { class: 'dot-live' }), 'WebGL2 · Web Worker · TypeScript');

const topbar = el('header', { class: 'topbar' }, brand, nav, statusChip);
const main = el('main');
appEl.appendChild(topbar);
appEl.appendChild(main);

const controllers: Record<PageId, PageController> = {
  design: mountDesignPage(app),
  place: mountPlacePage(app),
  reverse: mountReversePage(app),
  preview: mountPreviewPage(app),
};
for (const p of PAGES) main.appendChild(controllers[p.id].root);

function syncRoute(): void {
  const page = app.state.page;
  for (const p of PAGES) {
    const active = p.id === page;
    navButtons.get(p.id)?.classList.toggle('active', active);
    const c = controllers[p.id];
    c.root.classList.toggle('active', active);
    if (active) c.show?.();
    else c.hide?.();
  }
}
app.subscribe(syncRoute);
syncRoute();

// 浏览器自动化 / 人工复验接口（scripts/browser-check.mjs 使用）
declare global {
  interface Window {
    __snuff?: {
      app: App;
      runSelfCheck: () => void;
      runReverse: (size?: number) => Promise<unknown>;
      debugHitParity: (w?: number, h?: number) => Promise<{ checked: number; maxErrMm: number; tirMismatch: number }>;
      getFps: () => number;
    };
  }
}
window.__snuff = {
  app,
  runSelfCheck: () => app.runSelfCheck(),
  runReverse: (size = 2000) => app.runReverse(size),
  debugHitParity: (w = 320, h = 240) => app.debugHitParity(w, h),
  getFps: () => app.state.fps,
};

window.addEventListener('error', (e) => {
  console.error('[snuff:error]', e.message, e.filename, e.lineno);
});
window.addEventListener('unhandledrejection', (e) => {
  console.error('[snuff:unhandledrejection]', e.reason);
});
