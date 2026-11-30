import './styles.css';
import { clearAll, loadState, loadToken } from './store.ts';
import { SyncEngine } from './sync.ts';
import { mountApp } from './ui/app.ts';
import { showLogin } from './ui/login.ts';
import { checkStatusBarInset, watchSystemTheme } from './theme.ts';
import { registerServiceWorker } from './update.ts';

const root = document.getElementById('app') as HTMLElement;
// iOS only applies :active styles when a touchstart listener exists.
document.addEventListener('touchstart', () => undefined, { passive: true });
let unmount: (() => void) | null = null;
watchSystemTheme();
checkStatusBarInset();

function start(engine: SyncEngine): void {
  unmount = mountApp(root, engine, () => {
    engine.stop();
    if (unmount) unmount();
    unmount = null;
    clearAll();
    if (location.hash) location.hash = '';
    login();
  });
}

function login(): void {
  showLogin(root, (engine) => start(engine));
}

const token = loadToken();
if (token) {
  // Render cached data immediately, then sync in the background.
  const engine = new SyncEngine(token, loadState());
  start(engine);
  engine.sync();
} else {
  login();
}

// Service workers need a secure context, so this is a no-op over http://<LAN IP> in dev.
if (!__DEV__ && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', registerServiceWorker);
}
