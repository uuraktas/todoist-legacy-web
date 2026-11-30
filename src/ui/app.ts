// App shell: sidebar (Today, Inbox, projects) + main list. Hash routing gives in-app navigation,
// since a home-screen web app has no browser back button.
import { colorHex } from '../colors.ts';
import { todayKey } from '../dates.ts';
import { getThemePref, setThemePref } from '../theme.ts';
import type { ThemePref } from '../theme.ts';
import type { SyncEngine } from '../sync.ts';
import { counts, inboxProject, projectRows, projectTree, todayRows, upcomingRows } from '../views.ts';
import type { Row } from '../views.ts';
import { clear, closest, h } from './dom.ts';
import { KeyedList } from './list.ts';
import type { Keyed } from './list.ts';
import { openEditor } from './editor.ts';
import type { EditorHandle } from './editor.ts';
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
}

const FOREGROUND_SYNC_AFTER_MS = 15000;
const PERIODIC_SYNC_MS = 5 * 60 * 1000;
const TOAST_MS = 5000;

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
      h('div', { class: 'theme-row' },
        h('span', { class: 'theme-label' }, 'Theme'),
        h('div', { class: 'theme-seg', role: 'group', 'aria-label': 'Theme' },
          [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map((t) =>
            h('button', { type: 'button', 'data-action': 'theme', 'data-theme': t[0] }, t[1])))),
      h('button', { class: 'link-btn', type: 'button', 'data-action': 'resync' }, 'Full resync'),
      h('button', { class: 'link-btn danger', type: 'button', 'data-action': 'logout' }, 'Log out & clear data')),
  );
  const scrim = h('div', { class: 'scrim', 'data-action': 'close-drawer' });
  const title = h('h1', { class: 'title' });
  const status = h('span', { class: 'status' });
  const refreshBtn = h('button', { class: 'icon-btn refresh', type: 'button', 'aria-label': 'Refresh', 'data-action': 'refresh' },
    h('span', { class: 'glyph' }, '↻'));
  const topbar = h('header', { class: 'topbar' },
    h('button', { class: 'icon-btn menu-btn', type: 'button', 'aria-label': 'Projects', 'data-action': 'open-drawer' }, '☰'),
    title, status, refreshBtn);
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
  let editor: EditorHandle | null = null;
  const banner = h('div', { class: 'banner', hidden: true },
    h('span', null, 'Todoist rejected your API token. '),
    h('button', { class: 'link-btn', type: 'button', 'data-action': 'logout' }, 'Log out'));
  const list = h('div', { class: 'list' });
  const empty = h('div', { class: 'empty', hidden: true });
  const scroller = h('div', { class: 'scroll' }, list, empty);
  const main = h('main', { class: 'main' }, topbar, banner, addForm, scroller);
  const layout = h('div', { class: 'layout' }, sidebar, scrim, main);
  const toast = h('div', { class: 'toast', role: 'status', 'data-action': 'dismiss-toast' });
  root.appendChild(layout);
  root.appendChild(toast);

  const rowsList = new KeyedList<RowModel>(list, buildRow);
  const navKeyed = new KeyedList<NavModel>(navList, buildNav);

  function buildNav(m: NavModel): HTMLElement {
    if (m.heading) return h('div', { class: 'sb-section' }, m.label);
    const a = h('a', { class: 'nav' + (m.active ? ' active' : ''), href: m.href },
      dot(m.color), h('span', { class: 'name' }, m.label), m.count ? h('span', { class: 'count' }, String(m.count)) : null);
    if (m.depth) a.style.paddingLeft = 16 + m.depth * 18 + 'px';
    return a;
  }

  function navModel(key: string, href: string, label: string, color: string, count: number, depth: number, active: boolean): NavModel {
    return { key, href, label, color, count, depth, active, heading: false, sig: [label, color, count, depth, active].join('|') };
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
      { key: 'h:projects', sig: 'h', href: '', label: 'Projects', color: '', count: 0, depth: 0, active: false, heading: true },
    ];
    const tree = projectTree(st, c.byProject);
    for (const e of tree) {
      const p = e.project;
      nav.push(navModel('p:' + p.id, '#/project/' + encodeURIComponent(p.id), p.name, colorHex(p.color), e.count, e.depth,
        route.name === 'project' && route.id === p.id));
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
      rows = upcomingRows(st, engine.hidden, today);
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
    rowsList.update(toModels(rows, {
      state: st, completing: engine.completing, today, nowMinutes: now.getHours() * 60 + now.getMinutes(),
    }));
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

  function syncThemeButtons(): void {
    const pref = getThemePref();
    const buttons = sidebar.querySelectorAll('[data-theme]');
    for (let i = 0; i < buttons.length; i++) {
      const b = buttons[i] as HTMLElement;
      const on = b.getAttribute('data-theme') === pref;
      b.className = on ? 'on' : '';
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function setDrawer(open: boolean): void {
    layout.className = 'layout' + (open ? ' drawer-open' : '');
  }

  // --- events ---
  function onClick(e: Event): void {
    const check = closest(e.target, '.check');
    if (check && list.contains(check)) {
      const id = check.getAttribute('data-id');
      if (id) engine.complete(id);
      return;
    }
    // Tapping anywhere else on a task opens the editor.
    const row = closest(e.target, '.task');
    if (row && list.contains(row)) {
      const id = row.getAttribute('data-id');
      if (id && !engine.completing[id] && !editor) {
        editor = openEditor(root, engine, id, projectOptions, () => {
          editor = null;
        });
      }
      return;
    }
    const act = closest(e.target, '[data-action]');
    if (!act) return;
    switch (act.getAttribute('data-action')) {
      case 'refresh':
        engine.sync();
        break;
      case 'resync':
        if (window.confirm('Re-download all tasks from Todoist?')) engine.fullResync();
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
      case 'theme':
        setThemePref(act.getAttribute('data-theme') as ThemePref);
        syncThemeButtons();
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
    setDrawer(false);
    if (editor) editor.close();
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

  syncThemeButtons();
  engine.onChange(scheduleRender);
  engine.onMessage(showToast);
  render();

  return function unmount(): void {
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
