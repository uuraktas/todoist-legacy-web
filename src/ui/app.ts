// App shell: sidebar (Today, Inbox, projects) + main list. Hash routing gives in-app navigation,
// since a home-screen web app has no browser back button.
import { colorHex } from '../colors.ts';
import { todayKey } from '../dates.ts';
import { loadParkedProjects } from '../store.ts';
import type { SyncEngine } from '../sync.ts';
import type { Project } from '../types.ts';
import { counts, inboxProject, partitionProjects, projectRows, projectTree, todayRows, upcomingRows } from '../views.ts';
import type { Row } from '../views.ts';
import { clear, closest, h } from './dom.ts';
import { KeyedList } from './list.ts';
import type { Keyed } from './list.ts';
import { enableDayDrag } from './drag.ts';
import { openEditor } from './editor.ts';
import { createFocusController } from './focus.ts';
import { openSettings } from './settings.ts';
import type { SettingsHandle } from './settings.ts';
import { buildRow, dot, toModels } from './rows.ts';
import type { RowModel } from './rows.ts';

type Route = { name: 'today' } | { name: 'upcoming' } | { name: 'inbox' } | { name: 'project'; id: string };

interface NavModel extends Keyed {
  href: string;
  label: string;
  color: string;
  count: number;
  depth: number;
  active: boolean;
  heading: boolean;
  toggle: boolean;
  expanded: boolean;
}

const FOREGROUND_SYNC_AFTER_MS = 15000;
const PERIODIC_SYNC_MS = 5 * 60 * 1000;
const TOAST_MS = 5000;
const UPCOMING_DAYS = 28;

function parseRoute(hash: string): Route {
  const m = /^#\/project\/([^/?]+)/.exec(hash);
  if (m) return { name: 'project', id: decodeURIComponent(m[1]) };
  if (hash === '#/inbox') return { name: 'inbox' };
  if (hash === '#/upcoming') return { name: 'upcoming' };
  return { name: 'today' };
}

function formatClock(ms: number): string {
  const d = new Date(ms);
  return d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
}

export function mountApp(root: HTMLElement, engine: SyncEngine, onLogout: () => void): () => void {
  clear(root);
  let route = parseRoute(location.hash);
  let lastToday = todayKey();
  let renderQueued = false;
  let toastTimer = 0;
  let adding = false;

  // --- static skeleton ---
  const navList = h('nav', { class: 'sb-list' });
  const sidebar = h('aside', { class: 'sidebar' },
    h('div', { class: 'sb-head' }, 'Todoist Legacy'),
    navList,
    h('div', { class: 'sb-foot' },
      // U+FE0E asks for the text (not emoji) form of the gear.
      h('button', { class: 'link-btn settings-btn', type: 'button', 'data-action': 'settings' },
        h('span', { class: 'gear', 'aria-hidden': 'true' }, '\u2699\ufe0e'), 'Settings')),
  );
  const scrim = h('div', { class: 'scrim', 'data-action': 'close-drawer' });
  const title = h('h1', { class: 'title' });
  const todayBadge = h('span', { class: 'load-badge', hidden: true });
  const titleWrap = h('div', { class: 'title-wrap' }, title, todayBadge);
  const topbarAction = h('button', { class: 'topbar-btn', type: 'button', hidden: true });
  const status = h('span', { class: 'status' });
  const refreshBtn = h('button', { class: 'icon-btn refresh', type: 'button', 'aria-label': 'Refresh', 'data-action': 'refresh' },
    h('span', { class: 'glyph' }, '↻'));
  const topbar = h('header', { class: 'topbar' },
    h('button', { class: 'icon-btn menu-btn', type: 'button', 'aria-label': 'Projects', 'data-action': 'open-drawer' }, '☰'),
    titleWrap, topbarAction, status, refreshBtn);
  const input = h('input', {
    class: 'add-input', type: 'text', autocomplete: 'off', autocapitalize: 'sentences', 'aria-label': 'New task',
    placeholder: 'Add task: “Buy milk tomorrow 9am p1”',
  });
  const addBtn = h('button', { class: 'add-btn', type: 'submit' }, 'Add');
  const clearAddBtn = h('button', {
    class: 'add-clear', type: 'button', 'aria-label': 'Clear new task', 'data-action': 'clear-add', hidden: true,
  }, '×');
  const projectSelect = h('select', { class: 'add-project', 'aria-label': 'Project for new task' });
  const descToggle = h('button', { class: 'chip-btn', type: 'button', 'data-action': 'toggle-desc' }, '+ Description');
  const descInput = h('textarea', {
    class: 'add-desc', rows: 3, placeholder: 'Description', 'aria-label': 'Description for new task', hidden: true,
  });
  const addForm = h('form', { class: 'addbar', action: '#' },
    h('div', { class: 'add-row' }, h('div', { class: 'add-field' }, input, clearAddBtn), addBtn),
    descInput,
    h('div', { class: 'add-opts' }, projectSelect, descToggle));
  let projectOptionsSig = '';
  let projectOptions: string[][] = [];
  let topProjects: Project[] = [];
  let parkedOpen = false;
  /** Days always shown in Upcoming; "Show 4 more weeks" extends it. */
  let upcomingDays = UPCOMING_DAYS;
  /** The open editor or settings panel; only one at a time. */
  let sheet: { close(): void } | null = null;
  /** The settings panel while it is open (it is also `sheet`), kept so renders can refresh it. */
  let settings: SettingsHandle | null = null;
  const focus = createFocusController(root, engine);
  const banner = h('div', { class: 'banner', hidden: true },
    h('span', null, 'Todoist rejected your API token. '),
    h('button', { class: 'link-btn', type: 'button', 'data-action': 'logout' }, 'Log out'));
  const list = h('div', { class: 'list' });
  const empty = h('div', { class: 'empty', hidden: true });
  const moreDaysBtn = h('button', { class: 'more-btn', type: 'button', 'data-action': 'more-days', hidden: true }, 'Show 4 more weeks');
  const scroller = h('div', { class: 'scroll' }, list, moreDaysBtn, empty);
  const main = h('main', { class: 'main' }, focus.bar, topbar, banner, addForm, scroller);
  const layout = h('div', { class: 'layout' }, sidebar, scrim, main);
  const toast = h('div', { class: 'toast', role: 'status', 'data-action': 'dismiss-toast' });
  root.appendChild(layout);
  root.appendChild(toast);

  const rowsList = new KeyedList<RowModel>(list, buildRow);
  // Hold a task and drag it onto another day (views with day headers only).
  const drag = enableDayDrag({
    list,
    scroller,
    enabled: () => route.name === 'today' || route.name === 'upcoming',
    onDrop: (id, day) => engine.reschedule(id, day),
  });
  const navKeyed = new KeyedList<NavModel>(navList, buildNav);

  function buildNav(m: NavModel): HTMLElement {
    if (m.toggle) {
      return h('button', {
        class: 'sb-toggle',
        type: 'button',
        'data-action': 'toggle-parked',
        'aria-expanded': m.expanded ? 'true' : 'false',
      }, m.label);
    }
    if (m.heading) return h('div', { class: 'sb-section' }, m.label);
    const a = h('a', { class: 'nav' + (m.active ? ' active' : ''), href: m.href },
      dot(m.color), h('span', { class: 'name' }, m.label), m.count ? h('span', { class: 'count' }, String(m.count)) : null);
    if (m.depth) a.style.paddingLeft = 16 + m.depth * 18 + 'px';
    return a;
  }

  function navModel(key: string, href: string, label: string, color: string, count: number, depth: number, active: boolean): NavModel {
    return {
      key, href, label, color, count, depth, active, heading: false, toggle: false, expanded: false,
      sig: [label, color, count, depth, active].join('|'),
    };
  }

  // --- rendering ---
  function scheduleRender(): void {
    if (renderQueued) return;
    renderQueued = true;
    window.requestAnimationFrame(() => {
      renderQueued = false;
      render();
    });
  }

  function render(): void {
    const st = engine.state;
    const now = new Date();
    const today = todayKey(now);
    lastToday = today;
    const c = counts(st, engine.hidden, today);
    const inbox = inboxProject(st);

    // Sidebar
    const nav: NavModel[] = [
      navModel('today', '#/today', 'Today', '#058527', c.today, 0, route.name === 'today'),
      navModel('upcoming', '#/upcoming', 'Upcoming', '#692fc2', 0, 0, route.name === 'upcoming'),
      navModel('inbox', '#/inbox', 'Inbox', '#246fe0', inbox ? c.byProject[inbox.id] || 0 : 0, 0, route.name === 'inbox'),
      { key: 'h:projects', sig: 'h', href: '', label: 'Projects', color: '', count: 0, depth: 0, active: false, heading: true, toggle: false, expanded: false },
    ];
    const tree = projectTree(st, c.byProject);
    topProjects = [];
    for (const e of tree) if (e.depth === 0) topProjects.push(e.project);
    if (settings) settings.setProjects(topProjects);
    const part = partitionProjects(tree, loadParkedProjects());
    for (const e of part.active) {
      const p = e.project;
      nav.push(navModel('p:' + p.id, '#/project/' + encodeURIComponent(p.id), p.name, colorHex(p.color), e.count, e.depth,
        route.name === 'project' && route.id === p.id));
    }
    if (part.parked.length) {
      const toggleLabel = (parkedOpen ? '\u25BE' : '\u25B8') + ' Parked';
      nav.push({
        key: 'h:parked', sig: 't|' + parkedOpen, href: '', label: toggleLabel, color: '', count: 0, depth: 0,
        active: false, heading: false, toggle: true, expanded: parkedOpen,
      });
      if (parkedOpen) {
        for (const e of part.parked) {
          const p = e.project;
          nav.push(navModel('p:' + p.id, '#/project/' + encodeURIComponent(p.id), p.name, colorHex(p.color), e.count, e.depth,
            route.name === 'project' && route.id === p.id));
        }
      }
    }
    navKeyed.update(nav);

    // Project picker for new tasks (rebuilt only when the project list changes).
    const opts: string[][] = [];
    if (inbox) opts.push([inbox.id, 'Inbox']);
    for (const e of tree) opts.push([e.project.id, new Array(e.depth + 1).join('   ') + e.project.name]);
    projectOptions = opts;
    const sig = JSON.stringify(opts);
    if (sig !== projectOptionsSig) {
      projectOptionsSig = sig;
      const cur = projectSelect.value;
      clear(projectSelect);
      for (const o of opts) projectSelect.appendChild(h('option', { value: o[0] }, o[1]));
      projectSelect.value = cur;
      if (projectSelect.selectedIndex < 0 || !cur) projectSelect.value = defaultProjectId();
      updateClearAdd();
    }

    // Main
    let rows: Row[] = [];
    let heading = 'Today';
    let emptyText = 'Nothing due today. Enjoy your day.';
    if (route.name === 'today') {
      rows = todayRows(st, engine.hidden, today);
    } else if (route.name === 'upcoming') {
      heading = 'Upcoming';
      rows = upcomingRows(st, engine.hidden, today, upcomingDays);
    } else {
      const pid = route.name === 'inbox' ? (inbox ? inbox.id : '') : route.id;
      const p = st.projects[pid];
      heading = route.name === 'inbox' ? 'Inbox' : p ? p.name : 'Project';
      emptyText = p ? 'No tasks here.' : st.lastSync ? 'This project no longer exists.' : 'Loading…';
      rows = p ? projectRows(st, engine.hidden, pid) : [];
    }
    if (!st.lastSync && !rows.length) emptyText = engine.status.error ? engine.status.error : 'Loading your tasks…';
    if (title.textContent !== heading) {
      title.textContent = heading;
      document.title = heading + ' – Todoist Legacy';
    }
    // Today load badge & topbar Focus/Check-in action
    if (route.name === 'today' && c.today > 0) {
      todayBadge.hidden = false;
      todayBadge.textContent = c.today + ' left';
      todayBadge.className = 'load-badge' + (c.today > 5 ? ' heavy' : '');
    } else {
      todayBadge.hidden = true;
    }
    let hasFocusableToday = false;
    if (route.name === 'today') {
      for (const r of rows) {
        if (r.kind === 'task' && !engine.completing[r.item.id]) {
          hasFocusableToday = true;
          break;
        }
      }
    }
    if (route.name === 'today' && hasFocusableToday) {
      topbarAction.hidden = false;
      topbarAction.textContent = '\u25B6\uFE0E Focus next';
      topbarAction.setAttribute('data-action', 'focus-next');
    } else if (route.name === 'project' && st.projects[route.id]) {
      topbarAction.hidden = false;
      topbarAction.textContent = 'Check-in';
      topbarAction.setAttribute('data-action', 'check-in');
    } else {
      topbarAction.hidden = true;
      topbarAction.removeAttribute('data-action');
    }

    rowsList.update(toModels(rows, {
      state: st, completing: engine.completing, today, nowMinutes: now.getHours() * 60 + now.getMinutes(),
    }));
    moreDaysBtn.hidden = route.name !== 'upcoming';
    empty.hidden = rows.length > 0;
    if (!rows.length) empty.textContent = emptyText;

    // Status
    const s = engine.status;
    status.className = 'status' + (s.error && !s.syncing ? ' error' : '');
    status.textContent = s.syncing ? 'Syncing…' : s.error ? s.error : st.lastSync ? 'Updated ' + formatClock(st.lastSync) : '';
    refreshBtn.className = 'icon-btn refresh' + (s.syncing ? ' spin' : '');
    banner.hidden = !s.authError;
    addBtn.disabled = adding;
    addBtn.textContent = adding ? 'Adding…' : 'Add';

    focus.syncView();
  }

  function showToast(msg: string): void {
    toast.textContent = msg;
    toast.className = 'toast show';
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toast.className = 'toast'), TOAST_MS);
  }

  /** New tasks go to the project being viewed; Today and Inbox default to the Inbox. */
  function defaultProjectId(): string {
    if (route.name === 'project') return route.id;
    const inbox = inboxProject(engine.state);
    return inbox ? inbox.id : '';
  }

  function setDescOpen(open: boolean): void {
    descInput.hidden = !open;
    descToggle.textContent = open ? '− Description' : '+ Description';
    if (open) descInput.focus();
    updateClearAdd();
  }

  /** The × shows only when the new-task form differs from its empty state. */
  function updateClearAdd(): void {
    const dirty = !!input.value || !descInput.hidden || !!descInput.value || projectSelect.value !== defaultProjectId();
    clearAddBtn.hidden = !dirty;
  }

  /** Abort creating a task: empty every field, reset the project and drop the keyboard. */
  function clearAdd(): void {
    input.value = '';
    descInput.value = '';
    projectSelect.value = defaultProjectId();
    setDescOpen(false);
    const active = document.activeElement as HTMLElement | null;
    if (active && active.blur) active.blur();
  }

  function setDrawer(open: boolean): void {
    layout.className = 'layout' + (open ? ' drawer-open' : '');
  }

  // --- events ---
  function onClick(e: Event): void {
    // The tap that ends a drag isn't a click on the task under the finger.
    if (drag.justDragged() && list.contains(e.target as Node)) return;
    const check = closest(e.target, '.check');
    if (check && list.contains(check)) {
      const id = check.getAttribute('data-id');
      if (id) engine.complete(id);
      return;
    }
    const focusBtn = closest(e.target, '.focus-btn');
    if (focusBtn && list.contains(focusBtn)) {
      const id = focusBtn.getAttribute('data-id');
      if (id && !engine.completing[id]) focus.openTask(id);
      return;
    }
    // Tapping anywhere else on a task opens the editor.
    const row = closest(e.target, '.task');
    if (row && list.contains(row)) {
      const id = row.getAttribute('data-id');
      if (id && !engine.completing[id] && !sheet) {
        sheet = openEditor(
          root,
          engine,
          id,
          projectOptions,
          () => {
            sheet = null;
          },
          (taskId) => {
            focus.openTask(taskId);
          },
        );
      }
      return;
    }
    const act = closest(e.target, '[data-action]');
    if (!act) return;
    switch (act.getAttribute('data-action')) {
      case 'refresh':
        engine.sync();
        break;
      case 'settings':
        setDrawer(false);
        if (!sheet) {
          sheet = settings = openSettings(root, {
            lastSync: engine.state.lastSync,
            topProjects,
            onParkedChange: () => scheduleRender(),
            onResync: () => engine.fullResync(),
            onLogout,
            onClose: () => {
              sheet = null;
              settings = null;
            },
          });
        }
        break;
      case 'focus-next': {
        const today = todayKey();
        const rows = todayRows(engine.state, engine.hidden, today);
        for (const r of rows) {
          if (r.kind === 'task' && !engine.completing[r.item.id]) {
            focus.openTask(r.item.id);
            break;
          }
        }
        break;
      }
      case 'check-in':
        if (route.name === 'project' && engine.state.projects[route.id]) {
          focus.openProject(route.id);
        }
        break;
      case 'move-overdue': {
        const today = todayKey();
        const rows = todayRows(engine.state, engine.hidden, today);
        const ids: string[] = [];
        for (const r of rows) {
          if (r.kind === 'task' && r.depth === 0 && r.due && r.due.key < today && !engine.completing[r.item.id]) {
            ids.push(r.item.id);
          }
        }
        if (!ids.length) break;
        if (ids.length > 1 && !window.confirm('Move all ' + ids.length + ' overdue tasks to Today?')) break;
        engine.rescheduleMany(ids, today);
        break;
      }
      case 'toggle-parked':
        parkedOpen = !parkedOpen;
        render();
        break;
      case 'logout':
        if (window.confirm('Log out and delete the token and all cached tasks from this device?')) onLogout();
        break;
      case 'open-drawer':
        setDrawer(true);
        break;
      case 'close-drawer':
        setDrawer(false);
        break;
      case 'more-days':
        upcomingDays += UPCOMING_DAYS;
        render();
        break;
      case 'clear-add':
        clearAdd();
        break;
      case 'toggle-desc':
        setDescOpen(descInput.hidden === true);
        break;
      case 'dismiss-toast':
        toast.className = 'toast';
        break;
    }
  }

  function onSubmit(e: Event): void {
    e.preventDefault();
    const text = input.value.replace(/^\s+|\s+$/g, '');
    if (!text || adding) return;
    adding = true;
    scheduleRender();
    const description = descInput.hidden ? '' : descInput.value.replace(/^\s+|\s+$/g, '');
    const ctx = {
      // A "#Project" typed in the text wins; the picker applies when the task lands in the Inbox.
      projectId: projectSelect.value || undefined,
      today: route.name === 'today',
      description: description || undefined,
    };
    engine.add(text, ctx).then(
      () => {
        adding = false;
        if (input.value.replace(/^\s+|\s+$/g, '') === text) {
          input.value = '';
          descInput.value = '';
          setDescOpen(false);
        }
        updateClearAdd();
        scheduleRender();
      },
      () => {
        adding = false;
        showToast('Couldn’t add task: ' + (engine.status.error || 'unknown error'));
        scheduleRender();
      },
    );
  }

  function onHashChange(): void {
    route = parseRoute(location.hash);
    if (route.name !== 'upcoming') upcomingDays = UPCOMING_DAYS;
    setDrawer(false);
    if (sheet) sheet.close();
    projectSelect.value = defaultProjectId();
    updateClearAdd();
    scroller.scrollTop = 0;
    render();
  }

  function maybeSync(): void {
    if (document.visibilityState === 'hidden') return;
    if (Date.now() - engine.state.lastSync > FOREGROUND_SYNC_AFTER_MS) engine.sync();
    if (todayKey() !== lastToday) scheduleRender();
  }

  function onVisibility(): void {
    if (document.visibilityState === 'hidden') engine.saveNow();
    else maybeSync();
  }

  function onPageShow(e: Event): void {
    if ((e as PageTransitionEvent).persisted) maybeSync();
  }

  const onPageHide = () => engine.saveNow();
  const onOnline = () => engine.sync();

  root.addEventListener('click', onClick);
  addForm.addEventListener('submit', onSubmit);
  input.addEventListener('input', updateClearAdd);
  descInput.addEventListener('input', updateClearAdd);
  projectSelect.addEventListener('change', updateClearAdd);
  window.addEventListener('hashchange', onHashChange);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('online', onOnline);
  window.addEventListener('themechange', scheduleRender);
  const periodic = window.setInterval(() => {
    if (document.visibilityState !== 'hidden') engine.sync();
  }, PERIODIC_SYNC_MS);
  // Re-render each minute so "overdue" times and the day rollover stay correct.
  const ticker = window.setInterval(() => {
    if (document.visibilityState !== 'hidden') scheduleRender();
  }, 60000);

  engine.onChange(scheduleRender);
  engine.onMessage(showToast);
  render();

  return function unmount(): void {
    focus.destroy();
    root.removeEventListener('click', onClick);
    window.removeEventListener('hashchange', onHashChange);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('themechange', scheduleRender);
    window.clearInterval(periodic);
    window.clearInterval(ticker);
    window.clearTimeout(toastTimer);
    clear(root);
  };
}
