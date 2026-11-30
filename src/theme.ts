// Light / dark / auto theme. iOS 12 has no system dark mode, so the choice is the user's;
// "auto" follows prefers-color-scheme where it exists (iOS 13+, desktops) and is light elsewhere.
export type ThemePref = 'auto' | 'light' | 'dark';

// Not under the "tl:" prefix, so the choice survives "Log out & clear data".
const KEY = 'tl-theme';
const DARK_QUERY = '(prefers-color-scheme: dark)';
const THEME_COLORS = { light: '#db4c3f', dark: '#1e1e1e' };

export function getThemePref(): ThemePref {
  try {
    const v = window.localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    /* storage unavailable */
  }
  return 'auto';
}

function systemDark(): boolean {
  return !!window.matchMedia && window.matchMedia(DARK_QUERY).matches;
}

export function applyTheme(): void {
  const pref = getThemePref();
  const dark = pref === 'dark' || (pref === 'auto' && systemDark());
  document.documentElement.classList.toggle('dark', dark);
  // Let the app re-render theme-dependent colours (e.g. when "auto" flips with the system).
  if (document.readyState !== 'loading') window.dispatchEvent(new Event('themechange'));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? THEME_COLORS.dark : THEME_COLORS.light);
}

export function setThemePref(pref: ThemePref): void {
  try {
    if (pref === 'auto') window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, pref);
  } catch {
    /* applies for this session only */
  }
  applyTheme();
}

/** Re-apply when the system theme changes (only matters for "auto"). */
export function watchSystemTheme(): void {
  if (!window.matchMedia) return;
  const mq = window.matchMedia(DARK_QUERY);
  // addListener is the API Safari 12 has; addEventListener on MediaQueryList came later.
  if (mq.addListener) mq.addListener(applyTheme);
}
