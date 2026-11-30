// Due-date handling. Never uses Date.parse: Safari 12 rejects Todoist's
// microsecond timestamps ("2018-11-15T12:00:00.000000") and parses ISO strings inconsistently.
import type { Due } from './types.ts';

export interface DueInfo {
  /** Local calendar day, "YYYY-MM-DD"; compares correctly as a string. */
  key: string;
  hasTime: boolean;
  /** Minutes since local midnight (0 when there is no time). */
  minutes: number;
  recurring: boolean;
}

const DUE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z)?)?$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const pad = (n: number) => (n < 10 ? '0' : '') + n;

export function dayKey(d: Date): string {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

export function todayKey(now: Date = new Date()): string {
  return dayKey(now);
}

export function parseDue(due: Due | null | undefined): DueInfo | null {
  if (!due || !due.date) return null;
  const m = DUE_RE.exec(due.date);
  if (!m) return null;
  const recurring = !!due.is_recurring;
  if (m[4] === undefined) {
    return { key: m[1] + '-' + m[2] + '-' + m[3], hasTime: false, minutes: 0, recurring };
  }
  if (m[7]) {
    // Fixed time zone: stored in UTC, show in the device's local time.
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)));
    return { key: dayKey(d), hasTime: true, minutes: d.getHours() * 60 + d.getMinutes(), recurring };
  }
  // Floating: wall-clock time in the user's zone.
  return { key: m[1] + '-' + m[2] + '-' + m[3], hasTime: true, minutes: +m[4] * 60 + +m[5], recurring };
}

function keyToDate(key: string): Date {
  // Noon avoids DST edge cases when diffing days.
  return new Date(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10), 12);
}

export function daysBetween(fromKey: string, toKey: string): number {
  return Math.round((keyToDate(toKey).getTime() - keyToDate(fromKey).getTime()) / 86400000);
}

export function formatTime(minutes: number): string {
  return Math.floor(minutes / 60) + ':' + pad(minutes % 60);
}

/** Short label such as "Today 9:00", "Yesterday", "Friday", "Mar 4", "Mar 4 2027". */
export function formatDue(info: DueInfo, today: string): string {
  const diff = daysBetween(today, info.key);
  const d = keyToDate(info.key);
  let label: string;
  if (diff === 0) label = 'Today';
  else if (diff === 1) label = 'Tomorrow';
  else if (diff === -1) label = 'Yesterday';
  else if (diff > 1 && diff < 7) label = WEEKDAYS[d.getDay()];
  else {
    label = MONTHS[d.getMonth()] + ' ' + d.getDate();
    if (info.key.slice(0, 4) !== today.slice(0, 4)) label += ' ' + d.getFullYear();
  }
  return info.hasTime ? label + ' ' + formatTime(info.minutes) : label;
}

/** Heading for the Today view, e.g. "Mon 30 Nov". */
export function formatDayHeading(key: string): string {
  const d = keyToDate(key);
  return WEEKDAYS[d.getDay()].slice(0, 3) + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
}

/** The day `n` days after `key` (n may be negative). */
export function addDays(key: string, n: number): string {
  const d = keyToDate(key);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}

/**
 * The `due.date` string for moving a task to `day` (YYYY-MM-DD), keeping its time of day:
 * all-day stays all-day, floating times stay floating, and fixed (UTC, "...Z") times keep the
 * same local wall-clock time on the new day.
 */
export function dueDateOnDay(due: Due | null | undefined, day: string): string {
  const info = parseDue(due);
  if (!info || !info.hasTime) return day;
  const hh = Math.floor(info.minutes / 60);
  const mm = info.minutes % 60;
  if (due && /Z$/.test(due.date)) {
    const d = new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), hh, mm);
    return (
      d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) +
      'T' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':00.000000Z'
    );
  }
  return day + 'T' + pad(hh) + ':' + pad(mm) + ':00.000000';
}
