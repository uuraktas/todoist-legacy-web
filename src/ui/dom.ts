// Minimal DOM builder. Strings become text nodes and attributes go through setAttribute, so
// user content is never parsed as HTML. Never use innerHTML with Todoist data.
type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number | boolean | null | undefined> | null,
  ...children: Array<Child | Child[]>
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = String(v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el: Node, children: Array<Child | Child[]>): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
}

export function clear(el: Node): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/** Element.closest exists in Safari 12, but event targets may be text nodes. */
export function closest(target: EventTarget | null, selector: string): HTMLElement | null {
  let n = target as Node | null;
  if (n && n.nodeType !== 1) n = n.parentNode;
  return n ? (n as Element).closest(selector) as HTMLElement | null : null;
}
