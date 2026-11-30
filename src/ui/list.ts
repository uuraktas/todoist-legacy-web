// Keyed list updater: reuses DOM nodes whose signature is unchanged, rebuilds only rows whose data
// changed, and moves nodes only when the order changed. Keeps work on the A7 proportional to changes.
export interface Keyed {
  key: string;
  /** Any change to what the row displays must change its signature. */
  sig: string;
}

interface Rec {
  sig: string;
  el: HTMLElement;
}

export class KeyedList<T extends Keyed> {
  private recs: Record<string, Rec> = {};
  private container: HTMLElement;
  private build: (row: T) => HTMLElement;

  constructor(container: HTMLElement, build: (row: T) => HTMLElement) {
    this.container = container;
    this.build = build;
  }

  update(input: T[]): void {
    const c = this.container;
    const seen: Record<string, true> = {};
    const rows = input.filter((r) => (seen[r.key] ? false : (seen[r.key] = true)));
    const old = this.recs;
    const next: Record<string, Rec> = {};
    for (const row of rows) {
      const rec = old[row.key];
      if (rec && rec.sig === row.sig) {
        next[row.key] = rec;
      } else {
        const el = this.build(row);
        if (rec && rec.el.parentNode === c) c.replaceChild(el, rec.el);
        next[row.key] = { sig: row.sig, el };
      }
      delete old[row.key];
    }
    for (const k in old) if (old[k].el.parentNode === c) c.removeChild(old[k].el);

    let cursor: Node | null = c.firstChild;
    for (const row of rows) {
      const el = next[row.key].el;
      if (el === cursor) cursor = cursor.nextSibling;
      else c.insertBefore(el, cursor);
    }
    this.recs = next;
  }
}
