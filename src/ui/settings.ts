// Settings panel (same sheet style as the task editor): appearance, focus, parked projects, sync and account.
import { colorHex } from '../colors.ts';
import { loadFocusSound, saveFocusSound } from '../focus-timer.ts';
import { loadParkedProjects, saveParkedProjects } from '../store.ts';
import { getThemePref, setThemePref } from '../theme.ts';
import type { ThemePref } from '../theme.ts';
import type { Project } from '../types.ts';
import { clear, closest, h } from './dom.ts';
import { dot } from './rows.ts';

export interface SettingsOptions {
  /** ms timestamp of the last successful sync, 0 if never. */
  lastSync: number;
  /** Top-level non-Inbox projects available to park. */
  topProjects: Project[];
  onParkedChange: () => void;
  onResync: () => void;
  onLogout: () => void;
  onClose: () => void;
}

export interface SettingsHandle {
  close(): void;
  /** Refreshes the parked-projects list (no-op when nothing changed). */
  setProjects(projects: Project[]): void;
}

const THEMES: Array<[ThemePref, string]> = [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']];

function formatSynced(ms: number): string {
  if (!ms) return 'Not synced yet';
  const d = new Date(ms);
  return 'Last synced ' + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
}

export function openSettings(host: HTMLElement, opts: SettingsOptions): SettingsHandle {
  const themeButtons = THEMES.map((t) => h('button', { type: 'button', 'data-set-theme': t[0] }, t[1]));
  const syncThemeButtons = () => {
    const pref = getThemePref();
    for (const b of themeButtons) {
      const on = b.getAttribute('data-set-theme') === pref;
      b.className = on ? 'on' : '';
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  };
  syncThemeButtons();

  // Focus chime On/Off (`tl:sound`)
  const soundButtons = [
    h('button', { type: 'button', 'data-set-sound': '1' }, 'On'),
    h('button', { type: 'button', 'data-set-sound': '0' }, 'Off'),
  ];
  const syncSoundButtons = () => {
    const on = loadFocusSound();
    soundButtons[0].className = on ? 'on' : '';
    soundButtons[0].setAttribute('aria-pressed', on ? 'true' : 'false');
    soundButtons[1].className = !on ? 'on' : '';
    soundButtons[1].setAttribute('aria-pressed', !on ? 'true' : 'false');
  };
  syncSoundButtons();

  // Parked projects (`tl:parked`)
  let parkedIds = loadParkedProjects();
  const isParked = (id: string) => parkedIds.indexOf(id) >= 0;
  let parkButtons: HTMLElement[] = [];
  let parkSig = '';
  const parkHost = h('div', null);
  /** (Re)builds the park list; called again whenever a sync changes the projects while the sheet is open. */
  const setProjects = (projects: Project[]) => {
    const sig = JSON.stringify(projects.map((p) => [p.id, p.name, p.color]));
    if (sig === parkSig) return;
    parkSig = sig;
    parkButtons = projects.map((p) =>
      h(
        'button',
        { class: 'set-row park-row', type: 'button', 'data-set-park': p.id },
        dot(colorHex(p.color)),
        h('span', { class: 'park-name' }, p.name),
        h('span', { class: 'park-state' }),
      ),
    );
    clear(parkHost);
    parkHost.appendChild(
      parkButtons.length
        ? h('div', { class: 'park-list' }, parkButtons)
        : h('div', { class: 'set-note' }, 'No projects to park.'),
    );
    syncParkButtons();
  };
  const syncParkButtons = () => {
    for (const b of parkButtons) {
      const id = b.getAttribute('data-set-park') || '';
      const on = isParked(id);
      b.className = 'set-row park-row' + (on ? ' parked' : '');
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      const st = b.querySelector('.park-state');
      if (st) st.textContent = on ? 'Parked' : 'Visible';
    }
  };
  setProjects(opts.topProjects);

  const panel = h('div', { class: 'sheet settings', role: 'dialog', 'aria-label': 'Settings' },
    h('div', { class: 'sheet-head' },
      h('span', { class: 'sheet-spacer' }),
      h('div', { class: 'sheet-title' }, 'Settings'),
      h('button', { class: 'chip-btn sheet-done', type: 'button', 'data-set': 'close' }, 'Done')),
    h('div', { class: 'ed-label' }, 'Appearance'),
    h('div', { class: 'theme-seg', role: 'group', 'aria-label': 'Theme' }, themeButtons),
    h('div', { class: 'ed-hint' }, 'iOS 12 has no system dark mode, so Auto is light there.'),
    h('div', { class: 'ed-label' }, 'Focus chime'),
    h('div', { class: 'theme-seg', role: 'group', 'aria-label': 'Focus chime' }, soundButtons),
    h('div', { class: 'ed-hint' }, 'Plays a soft chime when a Focus timer finishes.'),
    h('div', { class: 'ed-label' }, 'Parked projects'),
    parkHost,
    h('div', { class: 'ed-hint' }, 'Parked projects move into a collapsed drawer at the bottom of the sidebar, while staying available in project pickers.'),
    h('div', { class: 'ed-label' }, 'Sync'),
    h('div', { class: 'set-note' }, formatSynced(opts.lastSync)),
    h('button', { class: 'set-row', type: 'button', 'data-set': 'resync' }, 'Full resync'),
    h('div', { class: 'ed-hint' }, 'Re-downloads everything from Todoist. Useful if something looks out of date.'),
    h('div', { class: 'ed-label' }, 'Account'),
    h('button', { class: 'set-row danger', type: 'button', 'data-set': 'logout' }, 'Log out & clear data'),
    h('div', { class: 'ed-hint' }, 'Removes your API token and all cached tasks from this device.'),
  );
  const backdrop = h('div', { class: 'sheet-backdrop' }, panel);
  host.appendChild(backdrop);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    const active = document.activeElement as HTMLElement | null;
    if (active && active.blur) active.blur();
    if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    opts.onClose();
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) return close();
    const theme = closest(e.target, '[data-set-theme]');
    if (theme) {
      setThemePref(theme.getAttribute('data-set-theme') as ThemePref);
      syncThemeButtons();
      return;
    }
    const sound = closest(e.target, '[data-set-sound]');
    if (sound) {
      saveFocusSound(sound.getAttribute('data-set-sound') === '1');
      syncSoundButtons();
      return;
    }
    const park = closest(e.target, '[data-set-park]');
    if (park) {
      const pid = park.getAttribute('data-set-park');
      if (pid) {
        const idx = parkedIds.indexOf(pid);
        if (idx >= 0) parkedIds = parkedIds.filter((x) => x !== pid);
        else parkedIds = parkedIds.concat([pid]);
        saveParkedProjects(parkedIds);
        syncParkButtons();
        opts.onParkedChange();
      }
      return;
    }
    const act = closest(e.target, '[data-set]');
    if (!act) return;
    switch (act.getAttribute('data-set')) {
      case 'close':
        close();
        break;
      case 'resync':
        if (window.confirm('Re-download all tasks from Todoist?')) {
          close();
          opts.onResync();
        }
        break;
      case 'logout':
        if (window.confirm('Log out and delete the token and all cached tasks from this device?')) {
          close();
          opts.onLogout();
        }
        break;
    }
  });

  return { close, setProjects };
}
