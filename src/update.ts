// App updates. iOS 12 rarely relaunches a Home Screen app from scratch (switching back just resumes
// the page), so a passive service worker would keep serving the old version for a long time. Instead:
// - ask the browser to check sw.js whenever the app comes to the foreground (at most once a minute);
// - when a new worker takes over, reload. Not while the user is typing or editing: then wait until
//   the app is backgrounded and reload there, out of sight.

const CHECK_EVERY_MS = 60 * 1000;

/**
 * True while reloading would interrupt the user: a sheet (task editor, settings) is open, or a text
 * field has focus. An empty focused field counts too: the user has just tapped it to start typing,
 * and a reload would pull the keyboard away mid-word.
 */
function isBusy(): boolean {
  if (document.querySelector('.sheet')) return true;
  const a = document.activeElement;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
}

export function registerServiceWorker(): void {
  const sw = navigator.serviceWorker;
  // A first install also fires controllerchange; only reload when replacing an older version.
  const hadController = !!sw.controller;
  let reloading = false;

  const reload = () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  };

  sw.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    if (!isBusy()) {
      reload();
      return;
    }
    // Deliberately no timeout: the reload waits for the next time the app is backgrounded, however
    // long that takes, so it always happens out of sight. Until then the old version keeps running.
    const whenHidden = () => {
      if (document.visibilityState === 'hidden') {
        document.removeEventListener('visibilitychange', whenHidden);
        reload();
      }
    };
    document.addEventListener('visibilitychange', whenHidden);
  });

  sw.register('sw.js', { updateViaCache: 'none' }).then(
    (reg) => {
      let lastCheck = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - lastCheck < CHECK_EVERY_MS) return;
        lastCheck = Date.now();
        try {
          reg.update().catch(() => undefined);
        } catch {
          /* update() missing or throwing on old WebKit: the browser's own checks still apply */
        }
      });
    },
    () => undefined,
  );
}
