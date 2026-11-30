// Task editor: a panel over the list. Edits content, description, due date (natural language),
// priority and project. Saving is optimistic (see SyncEngine.edit).
import { formatDue, parseDue, todayKey } from '../dates.ts';
import type { SyncEngine } from '../sync.ts';
import { closest, h } from './dom.ts';

const trim = (s: string) => s.replace(/^\s+|\s+$/g, '');

export interface EditorHandle {
  close(): void;
}

/**
 * Opens the editor for task `id` inside `host`. `projectOptions` is [id, label][] in sidebar order.
 * Calls `onClose` when dismissed (saved or cancelled).
 */
export function openEditor(
  host: HTMLElement,
  engine: SyncEngine,
  id: string,
  projectOptions: string[][],
  onClose: () => void,
): EditorHandle | null {
  const item = engine.state.items[id];
  if (!item) return null;

  const content = h('input', {
    class: 'ed-input', type: 'text', value: item.content, 'aria-label': 'Task name', autocapitalize: 'sentences',
  });
  const desc = h('textarea', { class: 'ed-input ed-desc', rows: 3, placeholder: 'Description', 'aria-label': 'Description' });
  desc.value = item.description;

  const origDue = item.due ? item.due.string || '' : '';
  const due = h('input', {
    class: 'ed-input', type: 'text', value: origDue, autocomplete: 'off', autocapitalize: 'off',
    placeholder: 'No date. Try “tomorrow 9am” or “every monday”', 'aria-label': 'Due date',
  });
  const info = parseDue(item.due);
  const dueHint = h('div', { class: 'ed-hint' },
    info ? 'Now: ' + formatDue(info, todayKey()) + (info.recurring ? ', repeating' : '') : 'Todoist parses the text in your account language.');
  const clearDue = h('button', { class: 'chip-btn', type: 'button', 'data-ed': 'clear-due' }, 'Clear');

  let priority = item.priority;
  const prioButtons = [4, 3, 2, 1].map((p) =>
    h('button', { class: 'prio-btn p' + (5 - p), type: 'button', 'data-prio': p, 'aria-label': 'Priority ' + (5 - p) }, 'P' + (5 - p)));
  const syncPrio = () => {
    for (const b of prioButtons) {
      const on = Number(b.getAttribute('data-prio')) === priority;
      b.className = b.className.replace(/ on$/, '') + (on ? ' on' : '');
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  };
  syncPrio();

  const project = h('select', { class: 'add-project ed-project', 'aria-label': 'Project' });
  for (const o of projectOptions) project.appendChild(h('option', { value: o[0] }, o[1]));
  project.value = item.project_id;

  const saveBtn = h('button', { class: 'primary-btn ed-save', type: 'submit' }, 'Save');
  const form = h('form', { class: 'sheet', action: '#', role: 'dialog', 'aria-label': 'Edit task' },
    h('div', { class: 'sheet-head' },
      h('button', { class: 'chip-btn', type: 'button', 'data-ed': 'cancel' }, 'Cancel'),
      h('div', { class: 'sheet-title' }, 'Edit task'),
      saveBtn),
    content,
    desc,
    h('div', { class: 'ed-label' }, 'Due'),
    h('div', { class: 'ed-row' }, due, clearDue),
    dueHint,
    h('div', { class: 'ed-label' }, 'Priority'),
    h('div', { class: 'ed-row prio-row' }, prioButtons),
    h('div', { class: 'ed-label' }, 'Project'),
    project,
  );
  const backdrop = h('div', { class: 'sheet-backdrop' }, form);
  host.appendChild(backdrop);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    // Blur first so iOS 12 drops the keyboard and restores the viewport.
    const active = document.activeElement as HTMLElement | null;
    if (active && active.blur) active.blur();
    if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    onClose();
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) return close(); // tap outside the panel
    const prio = closest(e.target, '[data-prio]');
    if (prio) {
      priority = Number(prio.getAttribute('data-prio'));
      syncPrio();
      return;
    }
    const act = closest(e.target, '[data-ed]');
    if (!act) return;
    const a = act.getAttribute('data-ed');
    if (a === 'cancel') close();
    else if (a === 'clear-due') {
      due.value = '';
      due.focus();
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = trim(content.value);
    if (!text) {
      content.focus();
      return;
    }
    const description = trim(desc.value);
    engine.edit(id, {
      content: text === trim(item.content) ? undefined : text,
      description: description === trim(item.description) ? undefined : description,
      priority,
      dueString: trim(due.value) === trim(origDue) ? undefined : trim(due.value),
      projectId: project.value || undefined,
    });
    close();
  });

  return { close };
}
