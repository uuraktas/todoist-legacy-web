// Turns view rows into display models (with a signature for the keyed list) and builds row DOM.
import { colorHex, lighten } from '../colors.ts';
import { daysBetween, formatDue } from '../dates.ts';
import type { CacheState } from '../types.ts';
import type { Row } from '../views.ts';
import { h } from './dom.ts';

export type DueTone = 'overdue' | 'today' | 'tomorrow' | 'week' | 'later';

export interface TaskModel {
  kind: 'task';
  key: string;
  sig: string;
  id: string;
  depth: number;
  content: string;
  desc: string;
  priority: number;
  due: string;
  dueTone: DueTone | '';
  recurring: boolean;
  labels: Array<[string, string]>;
  project: [string, string] | null;
  done: boolean;
}

export interface HeaderModel {
  kind: 'header';
  key: string;
  sig: string;
  title: string;
  tone: string;
  day: string;
  action: string;
}

export type RowModel = TaskModel | HeaderModel;

export interface ModelContext {
  state: CacheState;
  completing: Record<string, true>;
  today: string;
  nowMinutes: number;
}

/** Todoist markdown shown as plain text: [text](url) -> text, **bold** -> bold. */
export function plainText(s: string): string {
  return s.replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1').replace(/\*\*|__/g, '');
}

function firstLine(s: string): string {
  const i = s.indexOf('\n');
  return plainText(i < 0 ? s : s.slice(0, i)).slice(0, 200);
}

export function toModels(rows: Row[], ctx: ModelContext): RowModel[] {
  const out: RowModel[] = [];
  const labelColor: Record<string, string> = {};
  const dark = document.documentElement.classList.contains('dark');
  const tint = (hex: string) => (dark ? lighten(hex, 0.35) : hex);
  for (const id in ctx.state.labels) labelColor[ctx.state.labels[id].name] = tint(colorHex(ctx.state.labels[id].color));
  for (const r of rows) {
    if (r.kind === 'header') {
      const action = r.action || '';
      out.push({
        kind: 'header', key: r.key, sig: r.title + '|' + (r.tone || '') + '|' + (r.day || '') + '|' + action,
        title: r.title, tone: r.tone || '', day: r.day || '', action,
      });
      continue;
    }
    const it = r.item;
    let due = '';
    let dueTone: DueTone | '' = '';
    if (r.due) {
      due = formatDue(r.due, ctx.today);
      const diff = daysBetween(ctx.today, r.due.key);
      if (diff < 0 || (diff === 0 && r.due.hasTime && r.due.minutes < ctx.nowMinutes)) dueTone = 'overdue';
      else if (diff === 0) dueTone = 'today';
      else if (diff === 1) dueTone = 'tomorrow';
      else if (diff < 7) dueTone = 'week';
      else dueTone = 'later';
    }
    const labels: Array<[string, string]> = [];
    for (const name of it.labels) labels.push([name, labelColor[name] || tint(colorHex(''))]);
    let project: [string, string] | null = null;
    if (r.showProject) {
      const p = ctx.state.projects[it.project_id];
      project = p ? [p.inbox_project ? 'Inbox' : p.name, colorHex(p.color)] : null;
    }
    const m: TaskModel = {
      kind: 'task', key: r.key, sig: '', id: it.id, depth: r.depth,
      content: plainText(it.content), desc: firstLine(it.description), priority: it.priority,
      due, dueTone, recurring: !!(r.due && r.due.recurring), labels, project, done: !!ctx.completing[it.id],
    };
    m.sig = JSON.stringify([m.depth, m.content, m.desc, m.priority, m.due, m.dueTone, m.recurring, m.labels, m.project, m.done]);
    out.push(m);
  }
  return out;
}

export function buildRow(m: RowModel): HTMLElement {
  if (m.kind === 'header') {
    return h(
      'div',
      { class: 'sect' + (m.tone ? ' ' + m.tone : ''), role: 'heading', 'aria-level': 2, 'data-day': m.day || null },
      h('span', { class: 'sect-title' }, m.title),
      m.action === 'move-overdue'
        ? h('button', { class: 'sect-action', type: 'button', 'data-action': 'move-overdue' }, 'Move all → Today')
        : null,
    );
  }
  const el = h(
    'div',
    // API priority 4 is what users call p1, so invert for the CSS class.
    { class: 'task p' + (5 - m.priority) + (m.done ? ' done' : ''), 'data-id': m.id },
    h('button', { class: 'check', type: 'button', 'data-id': m.id, 'aria-label': 'Complete: ' + m.content },
      h('span', { class: 'ring' })),
    h('div', { class: 'body' },
      h('div', { class: 'content' }, m.content),
      m.desc ? h('div', { class: 'desc' }, m.desc) : null,
      m.due || m.labels.length || m.project
        ? h('div', { class: 'meta' },
            m.due ? h('span', { class: 'due ' + m.dueTone }, (m.recurring ? '↻ ' : '') + m.due) : null,
            m.labels.map((pair) => {
              const s = h('span', { class: 'label' }, '@' + pair[0]);
              s.style.color = pair[1];
              return s;
            }),
            m.project
              ? h('span', { class: 'proj' }, dot(m.project[1]), m.project[0])
              : null)
        : null),
    h('button', { class: 'focus-btn', type: 'button', 'data-id': m.id, 'aria-label': 'Focus: ' + m.content }, '\u25B6\uFE0E'),
  );
  if (m.depth) el.style.paddingLeft = m.depth * 32 + 'px';
  return el;
}

export function dot(color: string): HTMLElement {
  const d = h('span', { class: 'dot' });
  d.style.backgroundColor = color;
  return d;
}
