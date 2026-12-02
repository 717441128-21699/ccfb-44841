// 极简 DOM 构造辅助（项目不引入前端框架，界面用 TypeScript + 原生 DOM）
export type ElProps = {
  class?: string;
  text?: string;
  html?: string;
  value?: string | number;
  checked?: boolean;
  disabled?: boolean;
  placeholder?: string;
  title?: string;
  type?: string;
  min?: string | number;
  max?: string | number;
  step?: string | number;
  width?: string | number;
  height?: string | number;
  accept?: string;
  multiple?: boolean;
  dataset?: Record<string, string>;
  style?: Partial<CSSStyleDeclaration> | string;
  on?: Record<string, EventListenerOrEventListenerObject>;
  [key: string]: unknown;
};

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps | null = null,
  ...children: Array<Node | string | null | undefined | false>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props) {
    for (const [key, val] of Object.entries(props)) {
      if (val === undefined || val === null) continue;
      if (key === 'class') node.className = String(val);
      else if (key === 'text') node.textContent = String(val);
      else if (key === 'html') node.innerHTML = String(val);
      else if (key === 'dataset') {
        for (const [dk, dv] of Object.entries(val as Record<string, string>)) node.dataset[dk] = dv;
      } else if (key === 'style') {
        if (typeof val === 'string') node.setAttribute('style', val);
        else Object.assign(node.style, val);
      } else if (key === 'on') {
        for (const [ev, fn] of Object.entries(val as Record<string, EventListener>)) {
          node.addEventListener(ev, fn as EventListener);
        }
      } else if (key === 'value') {
        (node as HTMLInputElement).value = String(val);
      } else if (key === 'checked') {
        (node as HTMLInputElement).checked = Boolean(val);
      } else if (key === 'disabled') {
        (node as HTMLButtonElement).disabled = Boolean(val);
      } else if (key.startsWith('aria-') || key === 'role' || key === 'for' || key === 'id' || key === 'name') {
        node.setAttribute(key, String(val));
      } else {
        try {
          (node as unknown as Record<string, unknown>)[key] = val;
        } catch {
          node.setAttribute(key, String(val));
        }
      }
    }
  }
  for (const child of children) {
    if (child === false || child == null) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

/** 滑块行：标签 + 数值 + input，返回 { root, input, valueLabel } */
export function sliderRow(opts: {
  label: string;
  min: number; max: number; step: number;
  value: number;
  unit?: string;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}): { root: HTMLElement; input: HTMLInputElement; label: HTMLElement } {
  const valueLabel = el('span', { class: 'slider-value' },
    opts.format ? opts.format(opts.value) : `${opts.value}${opts.unit ?? ''}`);
  const input = el('input', {
    type: 'range', min: opts.min, max: opts.max, step: opts.step, value: opts.value,
    'aria-label': opts.label,
  }) as HTMLInputElement;
  input.addEventListener('input', () => {
    const v = Number(input.value);
    valueLabel.textContent = opts.format ? opts.format(v) : `${v}${opts.unit ?? ''}`;
    opts.onChange(v);
  });
  const root = el('label', { class: 'slider-row' },
    el('span', { class: 'slider-label' }, opts.label),
    valueLabel,
    input,
  );
  return { root, input, label: valueLabel };
}

export function badge(text: string, tone: 'ok' | 'warn' | 'bad' | 'info' = 'info'): HTMLElement {
  return el('span', { class: `badge badge-${tone}` }, text);
}
