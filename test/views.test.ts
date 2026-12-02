import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState } from '../src/store.ts';
import { counts, partitionProjects, projectRows, projectTree, todayRows, upcomingRows } from '../src/views.ts';
import type { Item } from '../src/types.ts';
import { item } from './fixtures.ts';

const T = '2026-11-30';
const keys = (rows: { key: string }[]) => rows.map((r) => r.key);

function state(items: Item[]) {
  const s = emptyState();
  for (const it of items) s.items[it.id] = it;
  s.projects.p1 = { id: 'p1', name: 'Inbox', color: 'grey', parent_id: null, child_order: 0, inbox_project: true, is_deleted: false, is_archived: false };
  s.projects.p2 = { id: 'p2', name: 'Work', color: 'blue', parent_id: null, child_order: 1, is_deleted: false, is_archived: false };
  s.projects.p3 = { id: 'p3', name: 'Sub', color: 'blue', parent_id: 'p2', child_order: 0, is_deleted: false, is_archived: false };
  s.sections.s1 = { id: 's1', name: 'Later', project_id: 'p1', section_order: 1, is_deleted: false, is_archived: false };
  return s;
}

test('today: overdue first, timed before untimed, then priority; subtasks nest', () => {
  const s = state([
    item('late', { due: { date: '2026-11-28' } }),
    item('p4', { due: { date: T }, priority: 1 }),
    item('p1', { due: { date: T }, priority: 4 }),
    item('timed', { due: { date: T + 'T08:00:00' } }),
    item('child', { due: { date: T }, parent_id: 'p4' }),
    item('future', { due: { date: '2026-12-01' } }),
    item('nodate'),
  ]);
  assert.deepEqual(keys(todayRows(s, {}, T)), ['h:overdue', 'late', 'h:today', 'timed', 'p1', 'p4', 'child']);
  const rows = todayRows(s, { late: true }, T);
  assert.deepEqual(keys(rows), ['h:today', 'timed', 'p1', 'p4', 'child'], 'hidden items are excluded');
});

test('project: unsectioned roots, then sections, children by child_order', () => {
  const s = state([
    item('b', { child_order: 2 }),
    item('a', { child_order: 1 }),
    item('a2', { parent_id: 'a', child_order: 2 }),
    item('a1', { parent_id: 'a', child_order: 1 }),
    item('x', { section_id: 's1' }),
    item('other', { project_id: 'p2' }),
  ]);
  const rows = projectRows(s, {}, 'p1');
  assert.deepEqual(keys(rows), ['a', 'a1', 'a2', 'b', 's:s1', 'x']);
  assert.deepEqual(rows.map((r) => (r.kind === 'task' ? r.depth : -1)), [0, 1, 1, 0, -1, 0]);
});

test('sidebar tree and counts', () => {
  const s = state([item('a', { due: { date: T } }), item('b', { project_id: 'p3' })]);
  const c = counts(s, {}, T);
  assert.equal(c.today, 1);
  assert.deepEqual(projectTree(s, c.byProject).map((e) => [e.project.id, e.depth, e.count]), [['p2', 0, 0], ['p3', 1, 1]]);
});

test('upcoming: overdue, the next 7 days always, later days only when they have tasks', () => {
  const s = state([
    item('late', { due: { date: '2026-11-20' } }),
    item('tue', { due: { date: '2026-12-01T10:00:00' } }),
    item('wed', { due: { date: '2026-12-02' } }),
    item('far', { due: { date: '2027-01-15' } }),
    item('farChild', { due: { date: '2027-01-20' }, parent_id: 'far' }),
    item('nodate'),
  ]);
  const rows = upcomingRows(s, {}, T, 7);
  assert.deepEqual(keys(rows), [
    'h:overdue', 'late',
    'd:2026-11-30', 'd:2026-12-01', 'tue', 'd:2026-12-02', 'wed',
    'd:2026-12-03', 'd:2026-12-04', 'd:2026-12-05', 'd:2026-12-06',
    'd:2027-01-15', 'far', 'farChild',
  ]);
  const titles = rows.filter((r) => r.kind === 'header').map((r) => (r as { title: string }).title);
  assert.equal(titles[1], 'Today · Mon 30 Nov');
  assert.equal(titles[2], 'Tomorrow · Tue 1 Dec');
  assert.equal(titles[3], 'Wed 2 Dec');
  assert.equal(titles[titles.length - 1], 'Fri 15 Jan 2027');
});

test('today: a Today header follows Overdue even when nothing is due today (drop target)', () => {
  const s = state([item('late', { due: { date: '2026-11-20' } })]);
  const rows = todayRows(s, {}, T);
  assert.deepEqual(keys(rows), ['h:overdue', 'late', 'h:today']);
  assert.equal(rows[0].kind === 'header' ? rows[0].action : undefined, 'move-overdue');
  assert.deepEqual(keys(todayRows(s, { late: true }, T)), [], 'nothing at all: empty, so the empty state shows');
});

test('partitionProjects separates parked projects and their descendants from active projects', () => {
  const s = state([
    item('t1', { project_id: 'p2' }),
    item('t2', { project_id: 'p3' }),
    item('t3', { project_id: 'p4' }),
  ]);
  s.projects.p4 = { id: 'p4', name: 'Deep', color: 'blue', parent_id: 'p3', child_order: 0, is_deleted: false, is_archived: false };
  s.projects.p5 = { id: 'p5', name: 'Personal', color: 'green', parent_id: null, child_order: 2, is_deleted: false, is_archived: false };
  const c = counts(s, {}, T);
  const tree = projectTree(s, c.byProject);
  assert.deepEqual(tree.map((e) => e.project.id), ['p2', 'p3', 'p4', 'p5']);

  // Parking root p2 also parks its child p3 and grandchild p4, while leaving p5 active
  const part = partitionProjects(tree, ['p2', 'nonexistent']);
  assert.deepEqual(part.active.map((e) => e.project.id), ['p5']);
  assert.deepEqual(part.parked.map((e) => e.project.id), ['p2', 'p3', 'p4']);

  // Empty parked list keeps everything active
  const none = partitionProjects(tree, []);
  assert.deepEqual(none.active.map((e) => e.project.id), ['p2', 'p3', 'p4', 'p5']);
  assert.deepEqual(none.parked, []);

  // Parking a nested project parks only it and its children
  const sub = partitionProjects(tree, ['p3']);
  assert.deepEqual(sub.active.map((e) => e.project.id), ['p2', 'p5']);
  assert.deepEqual(sub.parked.map((e) => e.project.id), ['p3', 'p4']);
});

test('project: a cyclic parent_id chain neither hangs nor duplicates rows', () => {
  const s = state([
    item('root', { project_id: 'p2' }),
    item('kid', { project_id: 'p2', parent_id: 'root' }),
    item('x', { project_id: 'p2', parent_id: 'y' }),
    item('y', { project_id: 'p2', parent_id: 'x' }),
  ]);
  const ks = keys(projectRows(s, {}, 'p2'));
  assert.deepEqual(ks.filter((k) => k === 'root' || k === 'kid'), ['root', 'kid']);
  assert.equal(new Set(ks).size, ks.length);
});
