import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BREAK_MS,
  createFocusSession,
  DEFAULT_FOCUS_MS,
  extendTimer,
  formatTimer,
  getRemainingMs,
  pauseTimer,
  resetTimer,
  setDuration,
  startBreakSession,
  startTimer,
  tickTimer,
} from '../src/focus-timer.ts';

test('formatTimer formats MM:SS and rounds partial seconds up', () => {
  assert.equal(formatTimer(25 * 60 * 1000), '25:00');
  assert.equal(formatTimer(25 * 60 * 1000 - 1), '25:00');
  assert.equal(formatTimer(24 * 60 * 1000 + 59 * 1000), '24:59');
  assert.equal(formatTimer(1000), '00:01');
  assert.equal(formatTimer(1), '00:01');
  assert.equal(formatTimer(0), '00:00');
  assert.equal(formatTimer(-5000), '00:00');
});

test('start, elapsed wall-clock calculation, pause, and resume', () => {
  const t0 = 1_700_000_000_000;
  let s = createFocusSession('task', 'item1', 'Write notes', 'Work');
  assert.equal(s.durationMs, DEFAULT_FOCUS_MS);
  assert.equal(getRemainingMs(s, t0), DEFAULT_FOCUS_MS);

  s = startTimer(s, t0);
  assert.equal(s.running, true);
  assert.equal(s.endAt, t0 + DEFAULT_FOCUS_MS);

  // 10 minutes later (e.g. after screen lock / tab switch)
  const t1 = t0 + 10 * 60 * 1000;
  assert.equal(getRemainingMs(s, t1), 15 * 60 * 1000);

  // Pause locks remaining time; wall-clock passing while paused does not subtract time
  s = pauseTimer(s, t1);
  assert.equal(s.running, false);
  assert.equal(s.endAt, 0);
  assert.equal(s.remainingMs, 15 * 60 * 1000);
  assert.equal(getRemainingMs(s, t1 + 30 * 60 * 1000), 15 * 60 * 1000);

  // Resume sets a fresh endAt from the paused remainingMs
  const t2 = t1 + 30 * 60 * 1000;
  s = startTimer(s, t2);
  assert.equal(s.running, true);
  assert.equal(s.endAt, t2 + 15 * 60 * 1000);
  assert.equal(getRemainingMs(s, t2 + 60 * 1000), 14 * 60 * 1000);
});

test('extendTimer adds time when paused, running, or finished', () => {
  const t0 = 1_000_000;
  const fiveMin = 5 * 60 * 1000;

  // Paused extension
  let s = createFocusSession('task', 'i1', 'Task', 'Inbox', fiveMin);
  s = extendTimer(s, fiveMin, t0);
  assert.equal(s.running, false);
  assert.equal(s.remainingMs, 10 * 60 * 1000);

  // Running extension after 2m elapsed (8m left + 5m = 13m)
  s = startTimer(s, t0);
  const t1 = t0 + 2 * 60 * 1000;
  s = extendTimer(s, fiveMin, t1);
  assert.equal(s.running, true);
  assert.equal(getRemainingMs(s, t1), 13 * 60 * 1000);
  assert.equal(s.endAt, t1 + 13 * 60 * 1000);

  // Finished extension starts immediately for the added time
  const doneTick = tickTimer(s, t1 + 20 * 60 * 1000);
  assert.equal(doneTick.justFinished, true);
  assert.equal(doneTick.session.finished, true);
  const extended = extendTimer(doneTick.session, fiveMin, t1 + 20 * 60 * 1000);
  assert.equal(extended.running, true);
  assert.equal(extended.finished, false);
  assert.equal(getRemainingMs(extended, t1 + 20 * 60 * 1000), fiveMin);
});

test('tickTimer transitions cleanly to finished once, and reset/setDuration/break work', () => {
  const t0 = 5_000_000;
  let s = createFocusSession('project', 'p1', 'Home', 'Project Check-In', 5 * 60 * 1000);
  s = startTimer(s, t0);

  const mid = tickTimer(s, t0 + 60 * 1000);
  assert.equal(mid.justFinished, false);
  assert.equal(mid.remainingMs, 4 * 60 * 1000);

  const end = tickTimer(mid.session, t0 + 5 * 60 * 1000 + 500);
  assert.equal(end.justFinished, true);
  assert.equal(end.remainingMs, 0);
  assert.equal(end.session.finished, true);
  assert.equal(end.session.running, false);

  // Subsequent ticks do not re-trigger justFinished
  const after = tickTimer(end.session, t0 + 6 * 60 * 1000);
  assert.equal(after.justFinished, false);
  assert.equal(after.remainingMs, 0);

  // Reset restores preset duration and clears finished
  const reset = resetTimer(end.session);
  assert.equal(reset.finished, false);
  assert.equal(reset.running, false);
  assert.equal(reset.remainingMs, 5 * 60 * 1000);

  // setDuration switches preset and pauses
  const changed = setDuration(startTimer(reset, t0), 15 * 60 * 1000);
  assert.equal(changed.running, false);
  assert.equal(changed.durationMs, 15 * 60 * 1000);
  assert.equal(changed.remainingMs, 15 * 60 * 1000);

  // Break session starts running immediately for 5m
  const brk = startBreakSession(t0);
  assert.equal(brk.kind, 'break');
  assert.equal(brk.running, true);
  assert.equal(brk.durationMs, BREAK_MS);
  assert.equal(brk.endAt, t0 + BREAK_MS);
});
