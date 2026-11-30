import { test } from 'node:test';
import assert from 'node:assert/strict';
import { daysBetween, formatDue, parseDue } from '../src/dates.ts';

test('parses all-day, floating and fixed dates', () => {
  assert.deepEqual(parseDue({ date: '2026-11-30' }), { key: '2026-11-30', hasTime: false, minutes: 0, recurring: false });
  // Floating with microseconds (Safari 12's Date.parse rejects this form).
  assert.deepEqual(parseDue({ date: '2026-11-30T09:05:00.000000', is_recurring: true }), {
    key: '2026-11-30', hasTime: true, minutes: 545, recurring: true,
  });
  const fixed = parseDue({ date: '2026-11-30T13:00:00.000000Z', timezone: 'Europe/Madrid' });
  const local = new Date(Date.UTC(2026, 10, 30, 13, 0, 0));
  assert.equal(fixed!.hasTime, true);
  assert.equal(fixed!.minutes, local.getHours() * 60 + local.getMinutes());
  assert.equal(parseDue(null), null);
  assert.equal(parseDue({ date: 'garbage' }), null);
});

test('formats relative labels', () => {
  const t = '2026-11-30';
  const info = (date: string) => parseDue({ date })!;
  assert.equal(formatDue(info('2026-11-30'), t), 'Today');
  assert.equal(formatDue(info('2026-12-01T09:00:00'), t), 'Tomorrow 9:00');
  assert.equal(formatDue(info('2026-11-29'), t), 'Yesterday');
  assert.equal(formatDue(info('2026-12-04'), t), 'Friday');
  assert.equal(formatDue(info('2026-12-25'), t), 'Dec 25');
  assert.equal(formatDue(info('2027-01-03'), t), 'Jan 3 2027');
  assert.equal(daysBetween('2026-03-28', '2026-03-30'), 2); // across a DST change
});
