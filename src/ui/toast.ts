// 轻量全局 toast
let timer: number | undefined;
export function toast(message: string, kind: 'info' | 'error' = 'info', ms = 2600): void {
  document.querySelectorAll('.toast').forEach((n) => n.remove());
  const node = document.createElement('div');
  node.className = `toast${kind === 'error' ? ' error' : ''}`;
  node.textContent = message;
  document.body.appendChild(node);
  window.clearTimeout(timer);
  timer = window.setTimeout(() => node.remove(), ms);
}
