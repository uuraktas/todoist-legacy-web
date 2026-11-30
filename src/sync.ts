// Sync engine. All network traffic goes through one serial queue so the sync_token never races:
// each request uses the token returned by the previous one. Commands queued while a request is in
// flight are batched into the next request, which also returns the incremental changes.
import * as api from './api.ts';
import { ApiError } from './api.ts';
import { applySync, descendantIds, emptyState, removeItemTree, saveState, upsertItem } from './store.ts';
import type { CacheState, Command, CommandError, Item, SyncResponse } from './types.ts';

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

const COMPLETE_HIDE_DELAY_MS = 350;
const SAVE_DELAY_MS = 400;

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
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.saveNow(), SAVE_DELAY_MS);
  }

  saveNow(): void {
    window.clearTimeout(this.saveTimer);
    if (!this.stopped) saveState(this.state);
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
    this.scheduleSave();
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

  /** Forget the sync token and cached data, then do a full sync. */
  fullResync(): Promise<void> {
    return this.enqueue(async () => {
      this.state = emptyState();
      this.emit();
    }).then(() => this.sync());
  }

  /** Queue a command; it is sent with the next request together with any others queued meanwhile. */
  private command(cmd: Command): Promise<CommandResult> {
    return new Promise<CommandResult>((resolve, reject) => {
      this.pending.push({ cmd, resolve, reject });
      if (this.queuedFlush) return;
      this.queuedFlush = this.enqueue(() => {
        this.queuedFlush = null;
        const batch = this.pending.splice(0, 100);
        if (!batch.length) return Promise.resolve();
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
    });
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

  /** Convenience for views. */
  getItem(id: string): Item | undefined {
    return this.state.items[id];
  }
}
