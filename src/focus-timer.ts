// Pure focus timer state & math, plus localStorage persistence under the tl: prefix.
export type FocusKind = 'task' | 'project' | 'break';

export interface FocusSession {
  kind: FocusKind;
  /** Task ID for 'task', project ID for 'project', '' for 'break'. */
  targetId: string;
  title: string;
  context: string;
  /** Chosen preset duration in ms (used by Reset). */
  durationMs: number;
  /** Remaining ms while paused or idle. */
  remainingMs: number;
  /** Wall-clock ms when timer reaches 0 while running; 0 otherwise. */
  endAt: number;
  running: boolean;
  finished: boolean;
  completed: boolean;
  minimized: boolean;
}

export interface TickResult {
  session: FocusSession;
  remainingMs: number;
  justFinished: boolean;
}

export const FOCUS_PRESETS = [5, 15, 25];
export const DEFAULT_FOCUS_MS = 25 * 60 * 1000;
export const BREAK_MS = 5 * 60 * 1000;

const KEY_FOCUS = 'tl:focus';
const KEY_SOUND = 'tl:sound';

function patch(s: FocusSession, overrides: Partial<FocusSession>): FocusSession {
  return Object.assign({}, s, overrides);
}

export function createFocusSession(
  kind: FocusKind,
  targetId: string,
  title: string,
  context: string,
  durationMs: number = DEFAULT_FOCUS_MS,
): FocusSession {
  return {
    kind,
    targetId,
    title,
    context,
    durationMs,
    remainingMs: durationMs,
    endAt: 0,
    running: false,
    finished: false,
    completed: false,
    minimized: false,
  };
}

export function getRemainingMs(session: FocusSession, now: number): number {
  if (session.finished) return 0;
  if (session.running && session.endAt > 0) return Math.max(0, session.endAt - now);
  return Math.max(0, session.remainingMs);
}

export function startTimer(session: FocusSession, now: number): FocusSession {
  if (session.running && session.endAt > 0) {
    const rem = getRemainingMs(session, now);
    if (rem <= 0) return patch(session, { running: false, endAt: 0, remainingMs: 0, finished: true });
    return session;
  }
  const rem = session.finished || session.remainingMs <= 0 ? session.durationMs : session.remainingMs;
  return patch(session, {
    running: true,
    finished: false,
    remainingMs: rem,
    endAt: now + rem,
  });
}

export function pauseTimer(session: FocusSession, now: number): FocusSession {
  if (!session.running) return session;
  const rem = getRemainingMs(session, now);
  if (rem <= 0) {
    return patch(session, { running: false, endAt: 0, remainingMs: 0, finished: true });
  }
  return patch(session, { running: false, endAt: 0, remainingMs: rem, finished: false });
}

export function resetTimer(session: FocusSession): FocusSession {
  return patch(session, {
    running: false,
    endAt: 0,
    remainingMs: session.durationMs,
    finished: false,
  });
}

export function setDuration(session: FocusSession, durationMs: number): FocusSession {
  return patch(session, {
    durationMs,
    running: false,
    endAt: 0,
    remainingMs: durationMs,
    finished: false,
  });
}

export function extendTimer(session: FocusSession, addMs: number, now: number): FocusSession {
  if (session.running) {
    const rem = getRemainingMs(session, now) + addMs;
    return patch(session, { running: true, finished: false, remainingMs: rem, endAt: now + rem });
  }
  if (session.finished) {
    return patch(session, { running: true, finished: false, remainingMs: addMs, endAt: now + addMs });
  }
  const rem = Math.max(0, session.remainingMs) + addMs;
  return patch(session, { running: false, finished: false, remainingMs: rem, endAt: 0 });
}

export function tickTimer(session: FocusSession, now: number): TickResult {
  if (session.running) {
    const rem = getRemainingMs(session, now);
    if (rem <= 0) {
      return {
        session: patch(session, { running: false, endAt: 0, remainingMs: 0, finished: true }),
        remainingMs: 0,
        justFinished: !session.finished,
      };
    }
    return { session, remainingMs: rem, justFinished: false };
  }
  return { session, remainingMs: getRemainingMs(session, now), justFinished: false };
}

export function startBreakSession(now: number, durationMs: number = BREAK_MS): FocusSession {
  return startTimer(createFocusSession('break', '', 'Take a breath', 'Break', durationMs), now);
}

export function formatTimer(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return (mins < 10 ? '0' : '') + mins + ':' + (secs < 10 ? '0' : '') + secs;
}

// --- persistence (tl: prefix so clearAll() wipes on logout) -------------------------------------

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadFocusSession(): FocusSession | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(KEY_FOCUS);
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<FocusSession>;
    if (!d || (d.kind !== 'task' && d.kind !== 'project' && d.kind !== 'break')) return null;
    if (typeof d.durationMs !== 'number' || typeof d.remainingMs !== 'number') return null;
    return {
      kind: d.kind,
      targetId: typeof d.targetId === 'string' ? d.targetId : '',
      title: typeof d.title === 'string' ? d.title : '',
      context: typeof d.context === 'string' ? d.context : '',
      durationMs: d.durationMs > 0 ? d.durationMs : DEFAULT_FOCUS_MS,
      remainingMs: Math.max(0, d.remainingMs),
      endAt: typeof d.endAt === 'number' ? d.endAt : 0,
      running: !!d.running,
      finished: !!d.finished,
      completed: !!d.completed,
      minimized: !!d.minimized,
    };
  } catch {
    return null;
  }
}

export function saveFocusSession(session: FocusSession): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(KEY_FOCUS, JSON.stringify(session));
  } catch {
    /* ignore */
  }
}

export function clearFocusSession(): void {
  const s = storage();
  if (!s) return;
  try {
    s.removeItem(KEY_FOCUS);
  } catch {
    /* ignore */
  }
}

/** Focus chime preference (`tl:sound`). Defaults to true (On). */
export function loadFocusSound(): boolean {
  const s = storage();
  if (!s) return true;
  try {
    return s.getItem(KEY_SOUND) !== '0';
  } catch {
    return true;
  }
}

export function saveFocusSound(enabled: boolean): void {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(KEY_SOUND, enabled ? '1' : '0');
  } catch {
    /* ignore */
  }
}
