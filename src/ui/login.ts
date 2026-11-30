// First-run screen: paste the personal API token. It is validated with a full sync before saving.
import { saveToken } from '../store.ts';
import { SyncEngine } from '../sync.ts';
import { clear, h } from './dom.ts';

export function showLogin(root: HTMLElement, onReady: (engine: SyncEngine, token: string) => void): void {
  clear(root);
  const input = h('input', {
    class: 'token-input', type: 'password', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off',
    spellcheck: 'false', 'aria-label': 'Todoist API token', placeholder: 'Paste your API token',
  });
  const btn = h('button', { class: 'primary-btn', type: 'submit' }, 'Connect');
  const msg = h('p', { class: 'login-msg', role: 'alert' });
  const form = h('form', { class: 'login-card', action: '#' },
    h('h1', null, 'Todoist Legacy'),
    h('p', null, 'A lightweight Todoist client for older iPads. Your tasks stay in Todoist; this app talks to api.todoist.com directly.'),
    h('ol', { class: 'steps' },
      h('li', null, 'Open Todoist on a computer or phone.'),
      h('li', null, 'Go to Settings → Integrations → Developer.'),
      h('li', null, 'Copy the API token and paste it below.')),
    input, btn, msg,
    h('p', { class: 'fine' }, 'The token gives full access to your Todoist account. It is stored only on this device and sent only to api.todoist.com. Use “Log out & clear data” to remove it.'),
  );
  root.appendChild(h('div', { class: 'login' }, form));

  let busy = false;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy) return;
    const token = input.value.replace(/\s+/g, '');
    if (!token) {
      msg.textContent = 'Paste your token first.';
      return;
    }
    busy = true;
    btn.disabled = true;
    btn.textContent = 'Checking…';
    msg.textContent = '';
    const engine = new SyncEngine(token, null);
    engine.sync().then(() => {
      busy = false;
      if (engine.status.error || !engine.state.lastSync) {
        engine.stop();
        btn.disabled = false;
        btn.textContent = 'Connect';
        msg.textContent = engine.status.authError
          ? 'That token was rejected. Check that you copied the whole token.'
          : engine.status.error || 'Could not connect to Todoist.';
        return;
      }
      if (!saveToken(token)) {
        window.alert('This browser is not allowing storage (Private Browsing?). You will need to paste the token again next time.');
      }
      engine.saveNow();
      onReady(engine, token);
    });
  });
  input.focus();
}
