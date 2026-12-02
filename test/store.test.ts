import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySync, descendantIds, emptyState } from '../src/store.ts';
import { buildAddChildCommand, hasChanges, localDue, planReschedule, prepareRescheduleMany } from '../src/sync.ts';
import type { Item, SyncResponse } from '../src/types.ts';
import { item } from './fixtures.ts';

const project = (id: string, extra = {}) => ({
  id, name: 'P' + id, color: 'red', parent_id: null, child_order: 0, is_deleted: false, is_archived: false, ...extra,
});

test('full sync replaces, incremental merges and removes', () => {
  let s = emptyState();
  s = applySync(s, {
    sync_token: 't1', full_sync: true,
    items: [item('a'), item('b'), item('c')],
    projects: [project('p1', { inbox_project: true })],
    sections: [], labels: [],
  } as SyncResponse, 1000);
  assert.equal(s.syncToken, 't1');
  assert.equal(s.lastSync, 1000);
  assert.deepEqual(Object.keys(s.items).sort(), ['a', 'b', 'c']);
  assert.equal(s.projects.p1.inbox_project, true);

  s = applySync(s, {
    sync_token: 't2', full_sync: false,
    items: [item('a', { content: 'renamed' }), item('b', { checked: true }), item('c', { is_deleted: true }), item('d')],
  } as SyncResponse);
  assert.equal(s.syncToken, 't2');
  assert.deepEqual(Object.keys(s.items).sort(), ['a', 'd']);
  assert.equal(s.items.a.content, 'renamed');
  assert.equal(s.projects.p1.name, 'Pp1', 'collections missing from an incremental response are kept');

  // A later full sync drops anything not in it.
  s = applySync(s, { sync_token: 't3', full_sync: true, items: [item('z')] } as SyncResponse);
  assert.deepEqual(Object.keys(s.items), ['z']);
  assert.ok(s.projects.p1, 'full sync without projects key keeps projects');
});

test('archived projects are dropped; extra fields are trimmed', () => {
  let s = emptyState();
  s = applySync(s, {
    sync_token: 't', full_sync: false,
    projects: [project('x', { is_archived: true }), project('y', { view_style: 'board' })],
    items: [{ ...item('a'), note_count: 3, added_at: 'x' } as unknown as Item],
  } as SyncResponse);
  assert.equal(s.projects.x, undefined);
  assert.equal((s.projects.y as unknown as Record<string, unknown>).view_style, undefined);
  assert.equal((s.items.a as unknown as Record<string, unknown>).note_count, undefined);
});

test('descendantIds walks subtasks', () => {
  const s = emptyState();
  for (const it of [item('a'), item('b', { parent_id: 'a' }), item('c', { parent_id: 'b' }), item('d')]) s.items[it.id] = it;
  assert.deepEqual(descendantIds(s, 'a').sort(), ['a', 'b', 'c']);
});

test('descendantIds terminates on a cyclic parent_id chain', () => {
  const s = emptyState();
  for (const it of [item('a', { parent_id: 'c' }), item('b', { parent_id: 'a' }), item('c', { parent_id: 'b' }), item('d', { parent_id: 'a' })]) {
    s.items[it.id] = it;
  }
  assert.deepEqual(descendantIds(s, 'a').sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(descendantIds(s, 'x'), ['x'], 'unknown id is returned alone');
});

test('hasChanges: only responses that touch cached records count', () => {
  assert.equal(hasChanges({ sync_token: 't', full_sync: false }), false);
  assert.equal(hasChanges({ sync_token: 't', full_sync: false, items: [], projects: [] }), false);
  assert.equal(hasChanges({ sync_token: 't', full_sync: true }), true);
  assert.equal(hasChanges({ sync_token: 't', full_sync: false, labels: [{ id: 'l', name: 'x', color: 'red', item_order: 0, is_deleted: true }] }), true);
});

test('localDue: dates the editor can parse become an optimistic due, natural language does not', () => {
  assert.deepEqual(localDue('2026-12-05'), { date: '2026-12-05', timezone: null, string: '2026-12-05', is_recurring: false });
  assert.deepEqual(localDue('2026-12-05T09:30'), { date: '2026-12-05T09:30', timezone: null, string: '2026-12-05T09:30', is_recurring: false });
  assert.equal(localDue('next friday'), null);
  assert.equal(localDue('every monday 9am'), null);
});

test('buildAddChildCommand builds item_add with temp_id and optional parent_id', () => {
  const sub = buildAddChildCommand('parent1', 'proj1', 'Break it down', 'u1', 'tmp1');
  assert.deepEqual(sub, {
    type: 'item_add',
    uuid: 'u1',
    temp_id: 'tmp1',
    args: { content: 'Break it down', project_id: 'proj1', parent_id: 'parent1' },
  });

  const root = buildAddChildCommand(null, 'proj1', 'Project step', 'u2', 'tmp2');
  assert.deepEqual(root, {
    type: 'item_add',
    uuid: 'u2',
    temp_id: 'tmp2',
    args: { content: 'Project step', project_id: 'proj1' },
  });
});

test('prepareRescheduleMany batches updates, preserves time & repeat, and snapshots before state', () => {
  const s = emptyState();
  s.items.a = item('a', { due: { date: '2026-11-28', string: 'Nov 28' } });
  s.items.b = item('b', {
    due: { date: '2026-11-29T09:30:00.000000', string: 'every day 9:30am', is_recurring: true, timezone: 'Europe/Berlin' },
  });
  s.items.c = item('c', { due: { date: '2026-12-01', string: 'today' } });

  let seq = 0;
  const prep = prepareRescheduleMany(s, ['a', 'b', 'a', 'c', 'missing'], '2026-12-01', () => 'u' + ++seq);

  // Deduplicates 'a', skips 'c' (already on target day) and 'missing'
  assert.equal(prep.cmds.length, 2);
  assert.deepEqual(prep.cmds[0], {
    type: 'item_update',
    uuid: 'u1',
    args: { id: 'a', due: { date: '2026-12-01' } },
  });
  assert.deepEqual(prep.cmds[1], {
    type: 'item_update',
    uuid: 'u2',
    args: {
      id: 'b',
      due: {
        date: '2026-12-01T09:30:00.000000',
        timezone: 'Europe/Berlin',
        string: 'every day 9:30am',
        is_recurring: true,
      },
    },
  });
  // Cache updated optimistically
  assert.equal(s.items.a.due && s.items.a.due.date, '2026-12-01');
  assert.equal(s.items.b.due && s.items.b.due.date, '2026-12-01T09:30:00.000000');
  assert.equal(s.items.b.due && s.items.b.due.is_recurring, true);
  // Before snapshots untouched for rollback
  assert.equal(prep.before.a.due && prep.before.a.due.date, '2026-11-28');
  assert.equal(prep.before.b.due && prep.before.b.due.date, '2026-11-29T09:30:00.000000');
  assert.deepEqual(prep.recurringChecks, [{ id: 'b', rule: 'every day 9:30am' }]);

  // planReschedule returns null when already on target day
  assert.equal(planReschedule(s.items.c, '2026-12-01'), null);
});
