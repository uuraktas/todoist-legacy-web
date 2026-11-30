// Settings panel (same sheet style as the task editor): appearance, sync and account.
import { getThemePref, setThemePref } from '../theme.ts';
import type { ThemePref } from '../theme.ts';
import { closest, h } from './dom.ts';

export interface SettingsOptions {
  /** ms timestamp of the last successful sync, 0 if never. */
  lastSync: number;
  onResync: () => void;
  onLogout: () => void;
  onClose: () => void;
}

export interface SettingsHandle {
  close(): void;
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

  const panel = h('div', { class: 'sheet settings', role: 'dialog', 'aria-label': 'Settings' },
    h('div', { class: 'sheet-head' },
      h('span', { class: 'sheet-spacer' }),
      h('div', { class: 'sheet-title' }, 'Settings'),
      h('button', { class: 'chip-btn sheet-done', type: 'button', 'data-set': 'close' }, 'Done')),
    h('div', { class: 'ed-label' }, 'Appearance'),
    h('div', { class: 'theme-seg', role: 'group', 'aria-label': 'Theme' }, themeButtons),
    h('div', { class: 'ed-hint' }, 'iOS 12 has no system dark mode, so Auto is light there.'),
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

  return { close };
}
