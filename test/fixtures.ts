import type { Item } from '../src/types.ts';

export function item(id: string, extra: Partial<Item> = {}): Item {
  return {
    id, project_id: 'p1', section_id: null, parent_id: null, content: 'Task ' + id, description: '',
    priority: 1, due: null, labels: [], child_order: 0, day_order: -1, checked: false, is_deleted: false,
    ...extra,
  };
}
