// Pure selectors that turn the cache into flat lists of rows for the UI.
import { addDays, daysBetween, formatDayHeading, parseDue } from './dates.ts';
import type { DueInfo } from './dates.ts';
import type { CacheState, Item, Project } from './types.ts';

export interface TaskRow {
  kind: 'task';
  key: string;
  item: Item;
  depth: number;
  due: DueInfo | null;
  /** Show the project name (Today view). */
  showProject: boolean;
}

export interface HeaderRow {
  kind: 'header';
  key: string;
  title: string;
  /** Visual tone: overdue headers are red. */
  tone?: 'overdue';
  /** The day (YYYY-MM-DD) this header starts; tasks can be dropped on it. */
  day?: string;
  /** Optional header action (e.g. "Move all → Today" on Today's Overdue header). */
  action?: 'move-overdue';
}

export type Row = TaskRow | HeaderRow;

export interface ProjectEntry {
  project: Project;
  depth: number;
  count: number;
}

export interface PartitionedProjects {
  active: ProjectEntry[];
  parked: ProjectEntry[];
}

type Hidden = Record<string, true>;

function visibleItems(state: CacheState, hidden: Hidden, pred: (i: Item) => boolean): Item[] {
  const out: Item[] = [];
  for (const id in state.items) {
    const it = state.items[id];
    if (!hidden[id] && pred(it)) out.push(it);
  }
  return out;
}

/**
 * Builds rows for a set of items, nesting each item under its parent when the parent is in the set.
 * Roots are ordered with `cmpRoot`, children by child_order.
 */
function treeRows(
  items: Item[],
  cmpRoot: (a: Item, b: Item) => number,
  showProject: boolean,
  dueCache: Record<string, DueInfo | null>,
): TaskRow[] {
  const inSet: Record<string, true> = {};
  for (const it of items) inSet[it.id] = true;
  const children: Record<string, Item[]> = {};
  const roots: Item[] = [];
  for (const it of items) {
    if (it.parent_id && inSet[it.parent_id]) (children[it.parent_id] || (children[it.parent_id] = [])).push(it);
    else roots.push(it);
  }
  roots.sort(cmpRoot);
  const rows: TaskRow[] = [];
  // Only roots start a walk, so a cyclic parent_id chain can't be reached from here today; the
  // guard keeps it that way if the root selection ever changes.
  const seen: Record<string, true> = {};
  const visit = (it: Item, depth: number) => {
    if (seen[it.id]) return;
    seen[it.id] = true;
    rows.push({ kind: 'task', key: it.id, item: it, depth, due: dueCache[it.id], showProject: showProject && depth === 0 });
    const kids = children[it.id];
    if (kids) {
      kids.sort(byChildOrder);
      for (const k of kids) visit(k, depth + 1);
    }
  };
  for (const r of roots) visit(r, 0);
  return rows;
}

function byChildOrder(a: Item, b: Item): number {
  return a.child_order - b.child_order;
}

export function inboxProject(state: CacheState): Project | null {
  for (const id in state.projects) if (state.projects[id].inbox_project) return state.projects[id];
  return null;
}

/** Dated tasks matching `include`, as a tree ordered by day, time, priority, then manual order. */
function datedTree(state: CacheState, hidden: Hidden, include: (d: DueInfo) => boolean): TaskRow[] {
  const due: Record<string, DueInfo | null> = {};
  const items = visibleItems(state, hidden, (it) => {
    const d = parseDue(it.due);
    due[it.id] = d;
    return !!d && include(d);
  });
  const cmp = (a: Item, b: Item): number => {
    const da = due[a.id] as DueInfo, db = due[b.id] as DueInfo;
    if (da.key !== db.key) return da.key < db.key ? -1 : 1;
    if (da.hasTime !== db.hasTime) return da.hasTime ? -1 : 1;
    if (da.minutes !== db.minutes) return da.minutes - db.minutes;
    if (a.priority !== b.priority) return b.priority - a.priority;
    if (a.day_order !== b.day_order) return a.day_order - b.day_order;
    return a.child_order - b.child_order;
  };
  return treeRows(items, cmp, true, due);
}

/** Today view: overdue tasks, then tasks due today. */
export function todayRows(state: CacheState, hidden: Hidden, today: string): Row[] {
  const rows = datedTree(state, hidden, (d) => d.key <= today);
  // The tree keeps subtasks with their parent; group by the root's day.
  const out: Row[] = [];
  let group = '';
  for (const r of rows) {
    if (r.depth === 0) {
      const g = (r.due as DueInfo).key < today ? 'overdue' : 'today';
      if (g !== group) {
        group = g;
        out.push(
          g === 'overdue'
            ? { kind: 'header', key: 'h:overdue', title: 'Overdue', tone: 'overdue', action: 'move-overdue' }
            : { kind: 'header', key: 'h:today', title: 'Today · ' + formatDayHeading(today), day: today },
        );
      }
    }
    out.push(r);
  }
  // Overdue but nothing due today: still show "Today" so overdue tasks can be dragged onto it.
  if (group === 'overdue') out.push({ kind: 'header', key: 'h:today', title: 'Today · ' + formatDayHeading(today), day: today });
  return out;
}

function dayTitle(key: string, today: string): string {
  const diff = daysBetween(today, key);
  const base = formatDayHeading(key) + (key.slice(0, 4) !== today.slice(0, 4) ? ' ' + key.slice(0, 4) : '');
  return diff === 0 ? 'Today · ' + base : diff === 1 ? 'Tomorrow · ' + base : base;
}

/**
 * Upcoming view: overdue, then one group per day. The first `alwaysDays` days (from today) are always
 * shown, even when empty, so there is somewhere to drop tasks; later days appear only with tasks.
 */
export function upcomingRows(state: CacheState, hidden: Hidden, today: string, alwaysDays = 28): Row[] {
  const rows = datedTree(state, hidden, () => true);
  const fixed: string[] = [];
  for (let i = 0; i < alwaysDays; i++) fixed.push(addDays(today, i));
  let nextFixed = 0;
  const out: Row[] = [];
  const header = (key: string) => out.push({ kind: 'header', key: 'd:' + key, title: dayTitle(key, today), day: key });
  // Emit empty fixed days that come before `key`.
  const fillUntil = (key: string) => {
    while (nextFixed < fixed.length && fixed[nextFixed] < key) header(fixed[nextFixed++]);
  };
  let group = '';
  for (const r of rows) {
    if (r.depth === 0) {
      const key = (r.due as DueInfo).key;
      const g = key < today ? 'overdue' : key;
      if (g !== group) {
        group = g;
        if (g === 'overdue') {
          out.push({ kind: 'header', key: 'h:overdue', title: 'Overdue', tone: 'overdue' });
        } else {
          fillUntil(g);
          if (fixed[nextFixed] === g) nextFixed++;
          header(g);
        }
      }
    }
    out.push(r);
  }
  fillUntil('9999-99-99');
  return out;
}

/** Project (or Inbox) view: tasks without a section first, then each section in order. */
export function projectRows(state: CacheState, hidden: Hidden, projectId: string): Row[] {
  const due: Record<string, DueInfo | null> = {};
  const items = visibleItems(state, hidden, (it) => {
    if (it.project_id !== projectId) return false;
    due[it.id] = parseDue(it.due);
    return true;
  });
  const rows = treeRows(items, byChildOrder, false, due);

  const sections = [];
  for (const id in state.sections) if (state.sections[id].project_id === projectId) sections.push(state.sections[id]);
  sections.sort((a, b) => a.section_order - b.section_order);

  // Bucket each root (with its subtree) by the root's section.
  const buckets: Record<string, Row[]> = { '': [] };
  for (const s of sections) buckets[s.id] = [];
  let current: Row[] = buckets[''];
  for (const r of rows) {
    if (r.depth === 0) current = buckets[r.item.section_id || ''] || buckets[''];
    current.push(r);
  }
  const out: Row[] = buckets[''];
  for (const s of sections) {
    out.push({ kind: 'header', key: 's:' + s.id, title: s.name });
    for (const r of buckets[s.id]) out.push(r);
  }
  return out;
}

/** Number of tasks per project and in Today, respecting optimistic hides. */
export function counts(state: CacheState, hidden: Hidden, today: string): { today: number; byProject: Record<string, number> } {
  const byProject: Record<string, number> = {};
  let t = 0;
  for (const id in state.items) {
    if (hidden[id]) continue;
    const it = state.items[id];
    byProject[it.project_id] = (byProject[it.project_id] || 0) + 1;
    const d = parseDue(it.due);
    if (d && d.key <= today) t++;
  }
  return { today: t, byProject };
}

/** Non-inbox projects as a depth-first tree ordered by child_order. */
export function projectTree(state: CacheState, byProject: Record<string, number>): ProjectEntry[] {
  const children: Record<string, Project[]> = {};
  const roots: Project[] = [];
  for (const id in state.projects) {
    const p = state.projects[id];
    if (p.inbox_project) continue;
    if (p.parent_id && state.projects[p.parent_id]) (children[p.parent_id] || (children[p.parent_id] = [])).push(p);
    else roots.push(p);
  }
  const cmp = (a: Project, b: Project) => a.child_order - b.child_order;
  const out: ProjectEntry[] = [];
  const visit = (p: Project, depth: number) => {
    out.push({ project: p, depth, count: byProject[p.id] || 0 });
    const kids = children[p.id];
    if (kids) {
      kids.sort(cmp);
      for (const k of kids) visit(k, depth + 1);
    }
  };
  roots.sort(cmp);
  for (const r of roots) visit(r, 0);
  return out;
}

/**
 * Splits a depth-first project tree into active and parked entries. Parking a project also parks
 * all of its descendants.
 */
export function partitionProjects(tree: ProjectEntry[], parkedIds: string[]): PartitionedProjects {
  const parkedSet: Record<string, true> = {};
  for (const id of parkedIds) parkedSet[id] = true;
  const active: ProjectEntry[] = [];
  const parked: ProjectEntry[] = [];
  let parkedDepth = -1;
  for (const e of tree) {
    if (parkedDepth >= 0 && e.depth > parkedDepth) {
      parked.push(e);
      continue;
    }
    parkedDepth = -1;
    if (parkedSet[e.project.id]) {
      parkedDepth = e.depth;
      parked.push(e);
    } else {
      active.push(e);
    }
  }
  return { active, parked };
}
