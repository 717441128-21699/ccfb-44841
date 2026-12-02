// 页面控制器统一接口：主路由在切换时调用 show/hide，卸载时 destroy。
export interface PageController {
  root: HTMLElement;
  show?: () => void;
  hide?: () => void;
  destroy?: () => void;
}
