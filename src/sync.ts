// Sync engine. All network traffic goes through one serial queue so the sync_token never races:
// each request uses the token returned by the previous one. Commands queued while a request is in
// flight are batched into the next request, which also returns the incremental changes.
import * as api from './api.ts';
import { dueDateOnDay, parseDue } from './dates.ts';
import { ApiError } from './api.ts';
import { applySync, descendantIds, emptyState, removeItemTree, saveState, upsertItem } from './store.ts';
import type { CacheState, Command, CommandError, Due, Item, SyncResponse } from './types.ts';

type CommandResult = 'ok' | CommandError;

interface PendingCommand {
  cmd: Command;
  resolve: (r: CommandResult) => void;
  reject: (e: unknown) => void;
}

export interface SyncStatus {
  syncing: boolean;
  error: string | null;
  authError: boolean;
}

export interface AddContext {
  /** Project the user is looking at; tasks that land in the Inbox are moved there. */
  projectId?: string;
  /** In the Today view, tasks without a date get "today". */
  today?: boolean;
  /** Set as the task description (Quick Add has no field for it). */
  description?: string;
}

export interface EditChanges {
  content?: string;
  description?: string;
  /** API priority: 4 = p1 ... 1 = p4. */
  priority?: number;
  /** Natural-language due string ("tomorrow 9am", "every monday"); '' removes the date. */
  dueString?: string;
  projectId?: string;
}

const COMPLETE_HIDE_DELAY_MS = 350;
const SAVE_DELAY_MS = 400;

export interface ReschedulePlan {
  dueArgs: Record<string, unknown>;
  nextDue: Due;
  recurring: boolean;
  rule: string;
}

export interface RescheduleBatch {
  before: Record<string, Item>;
  cmds: Command[];
  recurringChecks: Array<{ id: string; rule: string }>;
  firstTitle: string;
}

/** Builds a Sync API `item_add` command for a subtask (parentId set) or root project task. */
export function buildAddChildCommand(
  parentId: string | null,
  projectId: string,
  content: string,
  cmdUuid: string,
  tempId: string,
): Command {
  const args: Record<string, unknown> = { content, project_id: projectId };
  if (parentId) args.parent_id = parentId;
  return { type: 'item_add', uuid: cmdUuid, temp_id: tempId, args };
}

/** Computes the due-date update for moving `item` to `day`, preserving time of day and repeat rule. */
export function planReschedule(item: Item, day: string): ReschedulePlan | null {
  const old = item.due;
  const info = parseDue(old);
  if (info && info.key === day) return null;
  const date = dueDateOnDay(old, day);
  const recurring = !!(old && old.is_recurring);
  const dueArgs: Record<string, unknown> = { date };
  if (old && old.timezone) dueArgs.timezone = old.timezone;
  if (recurring && old) {
    dueArgs.string = old.string;
    dueArgs.is_recurring = true;
  }
  const nextDue: Due = {
    date,
    timezone: old ? old.timezone || null : null,
    string: recurring && old ? old.string : day,
    is_recurring: recurring,
  };
  return { dueArgs, nextDue, recurring, rule: recurring && old ? old.string || '' : '' };
}

/** Applies optimistic reschedules for `ids` onto `state` and returns snapshots + sync commands. */
export function prepareRescheduleMany(
  state: CacheState,
  ids: string[],
  day: string,
  makeUuid: () => string,
): RescheduleBatch {
  const seen: Record<string, true> = {};
  const before: Record<string, Item> = {};
  const cmds: Command[] = [];
  const recurringChecks: Array<{ id: string; rule: string }> = [];
  let firstTitle = '';
  for (const id of ids) {
    if (seen[id]) continue;
    seen[id] = true;
    const item = state.items[id];
    if (!item) continue;
    const plan = planReschedule(item, day);
    if (!plan) continue;
    if (!firstTitle) firstTitle = item.content;
    before[id] = JSON.parse(JSON.stringify(item));
    item.due = plan.nextDue;
    cmds.push({ type: 'item_update', uuid: makeUuid(), args: { id, due: plan.dueArgs } });
    if (plan.recurring) recurringChecks.push({ id, rule: plan.rule });
  }
  return { before, cmds, recurringChecks, firstTitle };
}

/** True if a sync response carries anything that changes the cached records. */
export function hasChanges(res: SyncResponse): boolean {
  if (res.full_sync) return true;
  const lists = [res.items, res.projects, res.sections, res.labels];
  for (const l of lists) if (l && l.length) return true;
  return false;
}

/**
 * The optimistic `due` for a due string the editor sends, when it can be understood locally
 * ("YYYY-MM-DD", as set by the date chips, optionally with a time). Natural language ("next friday")
 * is parsed by Todoist in the account's language, so it returns null and the server's answer is used.
 */
export function localDue(dueString: string): Due | null {
  if (!parseDue({ date: dueString })) return null;
  return { date: dueString, timezone: null, string: dueString, is_recurring: false };
}

function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return 'Something went wrong';
}

function commandErrorMessage(r: CommandError): string {
  return r.error || r.error_tag || 'command failed';
}

export class SyncEngine {
  state: CacheState;
  status: SyncStatus = { syncing: false, error: null, authError: false };
  /** Tasks shown as checked while their completion is in flight. */
  completing: Record<string, true> = {};
  /** Tasks hidden from every view because their (non-recurring) completion is in flight. */
  hidden: Record<string, true> = {};

  private token: string;
  private queue: Promise<unknown> = Promise.resolve();
  private queuedRead: Promise<void> | null = null;
  private queuedFlush: Promise<void> | null = null;
  private pending: PendingCommand[] = [];
  private listeners: Array<() => void> = [];
  private messageListeners: Array<(msg: string) => void> = [];
  private saveTimer = 0;
  /** The in-memory cache has changes that are not in localStorage yet. */
  private dirty = false;
  /** The user was told that saving failed; reset by the next successful save. */
  private saveWarned = false;
  private stopped = false;

  constructor(token: string, cached: CacheState | null) {
    this.token = token;
    this.state = cached || emptyState();
  }

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  onMessage(fn: (msg: string) => void): void {
    this.messageListeners.push(fn);
  }

  /** Stop all activity (log out). In-flight results are discarded. */
  stop(): void {
    this.stopped = true;
    window.clearTimeout(this.saveTimer);
    this.listeners = [];
    this.messageListeners = [];
  }

  private emit(): void {
    if (this.stopped) return;
    for (const fn of this.listeners) fn();
  }

  private say(msg: string): void {
    if (this.stopped) return;
    for (const fn of this.messageListeners) fn(msg);
  }

  private scheduleSave(): void {
    this.dirty = true;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.saveNow(), SAVE_DELAY_MS);
  }

  /** Persists the cache if it changed since the last successful save. */
  saveNow(): void {
    window.clearTimeout(this.saveTimer);
    if (this.stopped || !this.dirty) return;
    const ok = saveState(this.state);
    this.dirty = !ok;
    if (ok) {
      this.saveWarned = false;
    } else if (!this.saveWarned && this.messageListeners.length) {
      // Usually Safari's ~5 MB localStorage quota. Say it once (until a save works again).
      this.saveWarned = true;
      this.say('Couldn’t save your tasks for offline use on this device (storage is full or unavailable). They’ll download again on the next launch.');
    }
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = () => (this.stopped ? Promise.reject(new Error('stopped')) : job());
    const p = this.queue.then(run, run);
    this.queue = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  }

  /** One /sync round trip with the current token; applies the response to the cache. */
  private async roundTrip(commands: Command[]): Promise<SyncResponse> {
    const from = this.state.syncToken;
    let res: SyncResponse;
    try {
      res = await api.sync(this.token, from, commands);
    } catch (e) {
      // A rejected (e.g. expired) sync_token on a read-only request: fall back to a full sync.
      if (e instanceof ApiError && e.kind === 'http' && e.status === 400 && !commands.length && from !== '*') {
        res = await api.sync(this.token, '*');
      } else {
        throw e;
      }
    }
    if (this.stopped) throw new Error('stopped');
    this.state = applySync(this.state, res);
    // Serializing the whole cache is expensive on old iPads; skip it when nothing changed. The
    // persisted sync_token may then lag behind, which is fine: an older token still yields every
    // change since then (and a rejected one falls back to a full sync).
    if (commands.length || hasChanges(res)) this.scheduleSave();
    return res;
  }

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    this.status.syncing = true;
    this.emit();
    try {
      const r = await fn();
      this.status.error = null;
      this.status.authError = false;
      return r;
    } catch (e) {
      if (!this.stopped) {
        this.status.error = errorMessage(e);
        this.status.authError = e instanceof ApiError && e.kind === 'auth';
      }
      throw e;
    } finally {
      this.status.syncing = false;
      this.emit();
    }
  }

  /** Background sync. Calls made while one is already queued share it. */
  sync(): Promise<void> {
    if (this.queuedRead) return this.queuedRead;
    const p = this.enqueue(() => {
      this.queuedRead = null;
      return this.run(async () => {
        const res = await this.roundTrip([]);
        // Full-sync data can lag for large accounts; the docs advise an incremental follow-up.
        if (res.full_sync) {
          try {
            await this.roundTrip([]);
          } catch {
            /* the full sync already succeeded */
          }
        }
      });
    });
    this.queuedRead = p.catch(() => undefined);
    return this.queuedRead;
  }

  /**
   * Forget the sync token, then do a full sync. The cached data stays visible (and persisted) until
   * the full sync succeeds: applySync replaces every collection a full sync returns, so stale records
   * still disappear, but a failed resync never leaves the user with an empty app.
   */
  fullResync(): Promise<void> {
    return this.enqueue(async () => {
      this.state = { ...this.state, syncToken: '*' };
    }).then(() => this.sync());
  }

  /** Queue a command; it is sent with the next request together with any others queued meanwhile. */
  private command(cmd: Command): Promise<CommandResult> {
    return new Promise<CommandResult>((resolve, reject) => {
      this.pending.push({ cmd, resolve, reject });
      this.scheduleFlush();
    });
  }

  private scheduleFlush(): void {
    if (this.queuedFlush) return;
    this.queuedFlush = this.enqueue(() => {
      this.queuedFlush = null;
      const batch = this.pending.splice(0, 100);
      if (!batch.length) return Promise.resolve();
      if (this.pending.length) this.scheduleFlush();
      return this.run(async () => {
        let res: SyncResponse;
        try {
          res = await this.roundTrip(batch.map((p) => p.cmd));
        } catch (e) {
          for (const p of batch) p.reject(e);
          throw e;
        }
        const st = res.sync_status || {};
        for (const p of batch) {
          const r = st[p.cmd.uuid];
          p.resolve(r === undefined ? { error: 'no result from server' } : r);
        }
      });
    }).catch(() => undefined);
  }

  /** Complete a task with an optimistic UI update; rolled back if Todoist rejects it. */
  complete(id: string): void {
    const item = this.state.items[id];
    if (!item || this.completing[id]) return;
    const recurring = !!(item.due && item.due.is_recurring);
    const title = item.content;
    this.completing[id] = true;
    this.emit();

    let hiddenIds: string[] = [];
    const hideTimer = recurring
      ? 0
      : window.setTimeout(() => {
          hiddenIds = descendantIds(this.state, id);
          for (const h of hiddenIds) this.hidden[h] = true;
          this.emit();
        }, COMPLETE_HIDE_DELAY_MS);

    const cleanup = () => {
      window.clearTimeout(hideTimer);
      delete this.completing[id];
      for (const h of hiddenIds) delete this.hidden[h];
    };

    this.command({ type: 'item_close', uuid: api.uuid(), args: { id } }).then(
      (r) => {
        if (r === 'ok') {
          // Normally the sync response already removed it; make sure (recurring ones were updated).
          if (!recurring && this.state.items[id]) {
            removeItemTree(this.state, id);
            this.scheduleSave();
          }
          cleanup();
          this.emit();
        } else {
          cleanup();
          this.emit();
          this.say('Couldn’t complete “' + title + '”: ' + commandErrorMessage(r));
        }
      },
      (e) => {
        cleanup();
        this.emit();
        this.say('Couldn’t complete “' + title + '”: ' + errorMessage(e));
      },
    );
  }

  /** Quick Add (natural language), then apply view defaults and pull the changes. */
  add(text: string, ctx: AddContext): Promise<void> {
    return this.enqueue(() =>
      this.run(async () => {
        const item = await api.quickAdd(this.token, text);
        if (this.stopped) return;
        upsertItem(this.state, item);
        this.scheduleSave();
        this.emit();

        const cmds: Command[] = [];
        const landed = this.state.projects[item.project_id];
        if (ctx.projectId && ctx.projectId !== item.project_id && landed && landed.inbox_project) {
          cmds.push({ type: 'item_move', uuid: api.uuid(), args: { id: item.id, project_id: ctx.projectId } });
        }
        const update: Record<string, unknown> = {};
        if (ctx.today && !item.due) update.due = { string: 'today' };
        if (ctx.description) update.description = ctx.description;
        if (update.due || update.description) {
          update.id = item.id;
          cmds.push({ type: 'item_update', uuid: api.uuid(), args: update });
        }
        try {
          const res = await this.roundTrip(cmds);
          const st = res.sync_status || {};
          for (const c of cmds) {
            const r = st[c.uuid];
            if (r && r !== 'ok') this.say('Task added, but ' + c.type + ' failed: ' + commandErrorMessage(r));
          }
        } catch {
          // The task exists; the follow-up sync can happen later.
        }
      }),
    );
  }

  /** Add a child task under `parentId` (or a root task in `projectId` when `parentId` is null). */
  addChild(parentId: string | null, projectId: string, content: string): Promise<void> {
    const tempId = api.uuid();
    const cmd = buildAddChildCommand(parentId, projectId, content, api.uuid(), tempId);
    return this.enqueue(() => this.run(() => this.roundTrip([cmd]))).then((res) => {
      const st = res.sync_status || {};
      const r = st[cmd.uuid];
      if (r !== 'ok') {
        const msg = r ? commandErrorMessage(r) : 'no result from server';
        this.say('Couldn’t add “' + content + '”: ' + msg);
        throw new Error(msg);
      }
      const realId = res.temp_id_mapping && res.temp_id_mapping[tempId];
      if (realId && !this.state.items[realId]) {
        upsertItem(this.state, {
          id: realId, project_id: projectId, section_id: null, parent_id: parentId,
          content, description: '', priority: 1, due: null, labels: [],
          child_order: 0, day_order: -1, checked: false, is_deleted: false,
        });
        this.scheduleSave();
        this.emit();
      }
    });
  }

  /**
   * Edit a task optimistically. Only fields that differ from the cached task are sent, so saving
   * a recurring task without touching its date never resets the recurrence.
   * Rolls back (and re-syncs) if Todoist rejects any part.
   */
  edit(id: string, ch: EditChanges): void {
    const item = this.state.items[id];
    if (!item) {
      this.say('That task no longer exists.');
      return;
    }
    // Snapshot every task we may touch (moving a parent moves its subtasks).
    const affected = descendantIds(this.state, id);
    const before: Record<string, Item> = {};
    for (const a of affected) if (this.state.items[a]) before[a] = JSON.parse(JSON.stringify(this.state.items[a]));

    const args: Record<string, unknown> = { id };
    let changed = false;
    if (ch.content !== undefined && ch.content !== item.content) {
      args.content = item.content = ch.content;
      changed = true;
    }
    if (ch.description !== undefined && ch.description !== item.description) {
      args.description = item.description = ch.description;
      changed = true;
    }
    if (ch.priority !== undefined && ch.priority !== item.priority) {
      args.priority = item.priority = ch.priority;
      changed = true;
    }
    if (ch.dueString !== undefined) {
      const current = item.due ? item.due.string || '' : '';
      if (ch.dueString !== current) {
        // Todoist parses the string in the user's language; null removes the date.
        args.due = ch.dueString ? { string: ch.dueString } : null;
        // Show the new date right away when it can be parsed locally; the snapshot above covers rollback.
        if (!ch.dueString) item.due = null;
        else {
          const due = localDue(ch.dueString);
          if (due) item.due = due;
        }
        changed = true;
      }
    }
    const cmds: Command[] = [];
    if (changed) cmds.push({ type: 'item_update', uuid: api.uuid(), args });
    if (ch.projectId && ch.projectId !== item.project_id) {
      cmds.push({ type: 'item_move', uuid: api.uuid(), args: { id, project_id: ch.projectId } });
      // It becomes a root task of the project; its subtasks come along.
      item.parent_id = null;
      for (const a of affected) {
        const t = this.state.items[a];
        if (!t) continue;
        t.project_id = ch.projectId;
        t.section_id = null;
      }
    }
    if (!cmds.length) return;
    this.sendOptimistic(item.content, before, cmds);
  }

  /**
   * Move a task to another day (drag and drop), keeping its time of day. For a repeating task the
   * repeat rule is sent along; if Todoist still drops the repetition, the user is told the rule
   * so nothing changes silently.
   */
  reschedule(id: string, day: string): void {
    this.rescheduleMany([id], day);
  }

  /** Batch-reschedule multiple tasks to `day` in a single sync request, preserving time & repeat. */
  rescheduleMany(ids: string[], day: string): void {
    const prep = prepareRescheduleMany(this.state, ids, day, api.uuid);
    if (!prep.cmds.length) return;
    const label = prep.cmds.length === 1 ? prep.firstTitle : prep.cmds.length + ' tasks';
    this.sendOptimistic(label, prep.before, prep.cmds, () => {
      for (const chk of prep.recurringChecks) {
        const now = this.state.items[chk.id];
        if (now && now.due && !now.due.is_recurring) {
          this.say('Todoist removed the repeat from “' + now.content + '”. Open it and set the date to “' + chk.rule + '” again.');
        }
      }
    });
  }

  /** Emits the optimistic state, sends `cmds` in one request, and rolls back if any is rejected. */
  private sendOptimistic(title: string, before: Record<string, Item>, cmds: Command[], onOk?: () => void): void {
    this.scheduleSave();
    this.emit();
    const rollback = (why: string) => {
      for (const a in before) this.state.items[a] = before[a];
      this.scheduleSave();
      this.emit();
      this.say('Couldn’t save “' + title + '”: ' + why);
      this.sync(); // part of it may have been applied; re-read the truth
    };
    Promise.all(cmds.map((c) => this.command(c))).then(
      (results) => {
        for (const r of results) {
          if (r !== 'ok') {
            rollback(commandErrorMessage(r));
            return;
          }
        }
        if (onOk) onOk();
      },
      (e) => rollback(errorMessage(e)),
    );
  }

  /** Convenience for views. */
  getItem(id: string): Item | undefined {
    return this.state.items[id];
  }
}
