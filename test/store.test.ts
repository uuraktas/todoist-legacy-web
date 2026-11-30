import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySync, descendantIds, emptyState } from '../src/store.ts';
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
