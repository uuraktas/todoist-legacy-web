// Cache model: pure functions to merge Sync API responses, plus localStorage persistence.
import type { CacheState, Item, Label, Project, Section, SyncResponse } from './types.ts';

const VERSION = 'v1';
const KEY_STATE = 'tl:' + VERSION + ':state';
const KEY_TOKEN = 'tl:token';
const KEY_PARKED = 'tl:parked';
const PREFIX = 'tl:';

export function emptyState(): CacheState {
  return { syncToken: '*', lastSync: 0, items: {}, projects: {}, sections: {}, labels: {} };
}

// Trimmed copies keep localStorage small (Safari caps it at ~5 MB) and JSON.parse fast on the A7.
function slimItem(i: Item): Item {
  return {
    id: i.id,
    project_id: i.project_id,
    section_id: i.section_id || null,
    parent_id: i.parent_id || null,
    content: i.content || '',
    description: i.description || '',
    priority: i.priority || 1,
    due: i.due
      ? { date: i.due.date, timezone: i.due.timezone || null, string: i.due.string, is_recurring: !!i.due.is_recurring }
      : null,
    labels: i.labels || [],
    child_order: i.child_order || 0,
    day_order: typeof i.day_order === 'number' ? i.day_order : -1,
    checked: false,
    is_deleted: false,
  };
}

function slimProject(p: Project): Project {
  const out: Project = {
    id: p.id, name: p.name, color: p.color, parent_id: p.parent_id || null,
    child_order: p.child_order || 0, is_deleted: false, is_archived: false,
  };
  if (p.inbox_project) out.inbox_project = true;
  return out;
}

function slimSection(s: Section): Section {
  return {
    id: s.id, name: s.name, project_id: s.project_id, section_order: s.section_order || 0,
    is_deleted: false, is_archived: false,
  };
}

function slimLabel(l: Label): Label {
  return { id: l.id, name: l.name, color: l.color, item_order: l.item_order || 0, is_deleted: false };
}

function merge<T extends { id: string }>(
  target: Record<string, T>,
  incoming: T[] | undefined,
  isGone: (x: T) => boolean,
  slim: (x: T) => T,
): Record<string, T> {
  if (!incoming) return target;
  for (const x of incoming) {
    if (isGone(x)) delete target[x.id];
    else target[x.id] = slim(x);
  }
  return target;
}

/**
 * Applies a Sync response. On full_sync, every resource type present in the response replaces the
 * cached collection; otherwise records are upserted, and deleted/completed/archived ones removed.
 * Returns a new top-level object (collections are mutated in place when incremental, for speed).
 */
export function applySync(state: CacheState, res: SyncResponse, now: number = Date.now()): CacheState {
  const full = !!res.full_sync;
  const pick = <T>(cur: Record<string, T>, incoming: unknown[] | undefined): Record<string, T> =>
    full && incoming ? {} : cur;
  const next: CacheState = {
    syncToken: res.sync_token || state.syncToken,
    lastSync: now,
    items: pick(state.items, res.items),
    projects: pick(state.projects, res.projects),
    sections: pick(state.sections, res.sections),
    labels: pick(state.labels, res.labels),
  };
  merge(next.items, res.items, (i) => i.is_deleted || i.checked, slimItem);
  merge(next.projects, res.projects, (p) => p.is_deleted || p.is_archived, slimProject);
  merge(next.sections, res.sections, (s) => s.is_deleted || s.is_archived, slimSection);
  merge(next.labels, res.labels, (l) => l.is_deleted, slimLabel);
  return next;
}

/** Upserts a single item (e.g. the response of Quick Add). */
export function upsertItem(state: CacheState, item: Item): void {
  if (item.is_deleted || item.checked) delete state.items[item.id];
  else state.items[item.id] = slimItem(item);
}

/** Removes an item and all of its descendants from the cache. */
export function removeItemTree(state: CacheState, id: string): void {
  for (const d of descendantIds(state, id)) delete state.items[d];
}

/**
 * id plus the ids of all its subtasks, recursively. Each id appears once, so a corrupt cyclic
 * parent_id chain ends the walk instead of looping forever.
 */
export function descendantIds(state: CacheState, id: string): string[] {
  const children: Record<string, string[]> = {};
  for (const k in state.items) {
    const p = state.items[k].parent_id;
    if (p) (children[p] || (children[p] = [])).push(k);
  }
  const seen: Record<string, true> = {};
  seen[id] = true;
  const out = [id];
  for (let i = 0; i < out.length; i++) {
    const c = children[out[i]];
    if (!c) continue;
    for (const k of c) {
      if (seen[k]) continue;
      seen[k] = true;
      out.push(k);
    }
  }
  return out;
}

// --- persistence -------------------------------------------------------------------------------

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadToken(): string | null {
  const s = storage();
  try {
    return s ? s.getItem(KEY_TOKEN) : null;
  } catch {
    return null;
  }
}

/** Returns false when storage is unavailable (e.g. Safari private browsing throws on setItem). */
export function saveToken(token: string): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(KEY_TOKEN, token);
    return true;
  } catch {
    return false;
  }
}

export function loadState(): CacheState | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(KEY_STATE);
    if (!raw) return null;
    const st = JSON.parse(raw) as CacheState;
    if (!st || typeof st.syncToken !== 'string' || !st.items || !st.projects) return null;
    st.sections = st.sections || {};
    st.labels = st.labels || {};
    return st;
  } catch {
    return null;
  }
}

export function saveState(state: CacheState): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(KEY_STATE, JSON.stringify(state));
    return true;
  } catch {
    // Quota exceeded: drop the cache rather than keep a stale one; next launch does a full sync.
    try {
      s.removeItem(KEY_STATE);
    } catch {
      /* ignore */
    }
    return false;
  }
}

export function loadParkedProjects(): string[] {
  const s = storage();
  if (!s) return [];
  try {
    const raw = s.getItem(KEY_PARKED);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const out: string[] = [];
    for (const x of arr) if (typeof x === 'string') out.push(x);
    return out;
  } catch {
    return [];
  }
}

export function saveParkedProjects(ids: string[]): void {
  const s = storage();
  if (!s) return;
  try {
    if (ids.length) s.setItem(KEY_PARKED, JSON.stringify(ids));
    else s.removeItem(KEY_PARKED);
  } catch {
    /* ignore */
  }
}

/** Log out: removes the token and every cached key of this app. */
export function clearAll(): void {
  const s = storage();
  if (!s) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && k.indexOf(PREFIX) === 0) keys.push(k);
    }
    for (const k of keys) s.removeItem(k);
  } catch {
    /* ignore */
  }
}
