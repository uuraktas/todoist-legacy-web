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

/**
 * Home Screen apps use a transparent status bar. On iPhones the page then extends under it, but
 * on iPad (iOS 12) the page still starts below it: the window is 20px shorter than the screen.
 * So reserve status-bar space only when the window really is as tall as the screen. WebKit
 * normally reports the space as env(safe-area-inset-top); if it reports 0 there, the
 * "sb-fallback" class reserves iOS 12's 20pt status bar instead.
 */
export function checkStatusBarInset(): void {
  const update = () => {
    const standalone = !!(navigator as Navigator & { standalone?: boolean }).standalone;
    // screen.width/height are portrait values on iOS, whatever the orientation.
    const landscape = window.innerWidth > window.innerHeight;
    const screenHeight = landscape ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    const underStatusBar = standalone && window.innerHeight >= screenHeight - 1;
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;padding-top:env(safe-area-inset-top)';
    document.body.appendChild(probe);
    const inset = parseFloat(window.getComputedStyle(probe).paddingTop) || 0;
    document.body.removeChild(probe);
    document.documentElement.classList.toggle('sb-fallback', underStatusBar && inset === 0);
  };
  update();
  window.addEventListener('orientationchange', () => window.setTimeout(update, 300));
  window.addEventListener('resize', update);
}
