// Focus Mode: full-screen calm spotlight for a single task or a Project Check-In,
// timestamp-based Pomodoro timer persisted in tl:focus, Web Audio chime, and in-focus capture.
import { colorHex } from '../colors.ts';
import {
  BREAK_MS,
  createFocusSession,
  extendTimer,
  FOCUS_PRESETS,
  formatTimer,
  getRemainingMs,
  loadFocusSession,
  loadFocusSound,
  pauseTimer,
  resetTimer,
  saveFocusSession,
  setDuration,
  startBreakSession,
  startTimer,
  tickTimer,
  clearFocusSession,
} from '../focus-timer.ts';
import type { FocusSession } from '../focus-timer.ts';
import type { SyncEngine } from '../sync.ts';
import type { CacheState, Item } from '../types.ts';
import { inboxProject, projectRows } from '../views.ts';
import { clear, closest, h } from './dom.ts';
import { dot, plainText } from './rows.ts';

const FIVE_MIN_MS = 5 * 60 * 1000;
const CHECKIN_LIMIT = 6;
const HELPER_CUE = "If you can do, do; otherwise, plan; if you can't, read.";

type WebAudioCtor = new () => AudioContext;
let audioCtx: AudioContext | null = null;

function getAudioCtx(): AudioContext | null {
  if (audioCtx) return audioCtx;
  const w = window as unknown as { AudioContext?: WebAudioCtor; webkitAudioContext?: WebAudioCtor };
  const Ctor = w.AudioContext || w.webkitAudioContext;
  if (!Ctor) return null;
  try {
    audioCtx = new Ctor();
  } catch {
    audioCtx = null;
  }
  return audioCtx;
}

function unlockAudio(): void {
  const ctx = getAudioCtx();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended' && ctx.resume) {
      const p = ctx.resume();
      if (p && p.catch) p.catch(() => undefined);
    }
    const buf = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    /* audio unavailable */
  }
}

function playChime(): void {
  if (!loadFocusSound()) return;
  const ctx = getAudioCtx();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended' && ctx.resume) {
      const p = ctx.resume();
      if (p && p.catch) p.catch(() => undefined);
    }
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    for (let i = 0; i < notes.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t0 = now + i * 0.16;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(notes[i], t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.14, t0 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.75);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.8);
    }
  } catch {
    /* ignore */
  }
}

function blurActive(): void {
  const active = document.activeElement as HTMLElement | null;
  if (active && active.blur) active.blur();
}

const trim = (s: string) => s.replace(/^\s+|\s+$/g, '');

interface SubEntry {
  item: Item;
  depth: number;
}

function collectSubtasks(state: CacheState, hidden: Record<string, true>, rootId: string): SubEntry[] {
  const children: Record<string, Item[]> = {};
  for (const id in state.items) {
    if (hidden[id]) continue;
    const it = state.items[id];
    if (it.parent_id) (children[it.parent_id] || (children[it.parent_id] = [])).push(it);
  }
  const cmp = (a: Item, b: Item) => a.child_order - b.child_order;
  const out: SubEntry[] = [];
  // A corrupt cyclic parent_id chain would otherwise recurse until the stack overflows.
  const seen: Record<string, true> = {};
  seen[rootId] = true;
  const visit = (parentId: string, depth: number) => {
    const kids = children[parentId];
    if (!kids) return;
    kids.sort(cmp);
    for (const k of kids) {
      if (seen[k.id]) continue;
      seen[k.id] = true;
      out.push({ item: k, depth });
      visit(k.id, depth + 1);
    }
  };
  visit(rootId, 0);
  return out;
}

export interface FocusController {
  bar: HTMLElement;
  openTask(taskId: string): void;
  openProject(projectId: string): void;
  syncView(): void;
  isOpen(): boolean;
  destroy(): void;
}

export function createFocusController(host: HTMLElement, engine: SyncEngine): FocusController {
  let session: FocusSession | null = null;
  let tickInterval = 0;
  let captureMode: '' | 'park' | 'step' = '';
  let captureBusy = false;
  let captureFeedback = '';
  let feedbackTimer = 0;

  // --- minimized bar (mounted at top of .main) ---
  const barDot = h('span', { class: 'focus-bar-dot', 'aria-hidden': 'true' });
  const barTitle = h('span', { class: 'focus-bar-title' });
  const barTime = h('span', { class: 'focus-bar-time' });
  const bar = h(
    'button',
    { class: 'focus-bar', type: 'button', hidden: true, 'aria-label': 'Reopen Focus Mode' },
    barDot,
    barTitle,
    barTime,
    h('span', { class: 'focus-bar-open' }, 'Open'),
  );

  // --- full-screen overlay (z-index: 45) ---
  const eyebrow = h('div', { class: 'focus-eyebrow' });
  const titleEl = h('h2', { class: 'focus-title' });
  const descEl = h('div', { class: 'focus-desc', hidden: true });
  const timerEl = h('div', { class: 'focus-clock', role: 'timer', 'aria-live': 'off' }, '25:00');

  const presetButtons = FOCUS_PRESETS.map((mins) =>
    h('button', { class: 'focus-preset', type: 'button', 'data-f-mins': mins }, mins + 'm'),
  );
  const presetsRow = h('div', { class: 'focus-presets', role: 'group', 'aria-label': 'Timer duration' }, presetButtons);

  const startPauseBtn = h('button', { class: 'primary-btn focus-primary', type: 'button', 'data-f': 'toggle' }, 'Start');
  const resetBtn = h('button', { class: 'focus-sec-btn', type: 'button', 'data-f': 'reset' }, 'Reset');
  const plus5Btn = h('button', { class: 'focus-sec-btn', type: 'button', 'data-f': 'plus5' }, '+5m');
  const completeBtn = h('button', { class: 'focus-done-btn', type: 'button', 'data-f': 'complete' }, 'Complete');
  const controlsRow = h('div', { class: 'focus-controls' }, startPauseBtn, resetBtn, plus5Btn, completeBtn);

  // Banner for timer completion or task completion ("Done!")
  const bannerTitle = h('div', { class: 'focus-banner-title' });
  const bannerBreakBtn = h('button', { class: 'primary-btn focus-banner-btn', type: 'button', 'data-f': 'break' }, 'Start 5m break');
  const bannerPlus5Btn = h('button', { class: 'focus-sec-btn focus-banner-btn', type: 'button', 'data-f': 'plus5' }, '+5m');
  const bannerExitBtn = h('button', { class: 'focus-sec-btn focus-banner-btn', type: 'button', 'data-f': 'exit' }, 'Exit');
  const bannerBox = h(
    'div',
    { class: 'focus-banner', hidden: true, role: 'status' },
    bannerTitle,
    h('div', { class: 'focus-banner-actions' }, bannerBreakBtn, bannerPlus5Btn, bannerExitBtn),
  );

  // Subtasks / Project Check-In task list
  const itemsHeading = h('div', { class: 'focus-sub-head', hidden: true });
  const itemsList = h('div', { class: 'focus-sub-list' });
  const itemsMore = h('div', { class: 'focus-sub-more', hidden: true });
  const itemsWrap = h('div', { class: 'focus-sub-wrap', hidden: true }, itemsHeading, itemsList, itemsMore);

  // In-Focus Capture ("+ Park thought" & "+ Next step")
  const parkBtn = h('button', { class: 'focus-cap-toggle', type: 'button', 'data-f': 'cap-park' }, '+ Park thought');
  const stepBtn = h('button', { class: 'focus-cap-toggle', type: 'button', 'data-f': 'cap-step' }, '+ Next step');
  const capInput = h('input', {
    class: 'add-input focus-cap-input',
    type: 'text',
    autocomplete: 'off',
    autocapitalize: 'sentences',
  });
  const capSubmit = h('button', { class: 'add-btn focus-cap-submit', type: 'submit' }, 'Add');
  const capCancel = h('button', { class: 'chip-btn focus-cap-cancel', type: 'button', 'data-f': 'cap-close' }, 'Cancel');
  const capForm = h('form', { class: 'focus-cap-form', action: '#', hidden: true }, capInput, capSubmit, capCancel);
  const capNote = h('div', { class: 'focus-cap-note', role: 'status', hidden: true });
  const captureWrap = h(
    'div',
    { class: 'focus-capture' },
    h('div', { class: 'focus-cap-row' }, parkBtn, stepBtn),
    capForm,
    capNote,
  );

  const cueEl = h('p', { class: 'focus-cue' }, HELPER_CUE);

  const overlay = h(
    'div',
    { class: 'focus-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Focus Mode', hidden: true },
    h(
      'div',
      { class: 'focus-top' },
      eyebrow,
      h(
        'div',
        { class: 'focus-top-actions' },
        h('button', { class: 'chip-btn focus-top-btn', type: 'button', 'data-f': 'minimize' }, 'Minimize'),
        h('button', { class: 'chip-btn focus-top-btn', type: 'button', 'data-f': 'exit' }, 'Exit'),
      ),
    ),
    h(
      'div',
      { class: 'focus-scroll' },
      h(
        'div',
        { class: 'focus-body' },
        titleEl,
        descEl,
        bannerBox,
        timerEl,
        presetsRow,
        controlsRow,
        itemsWrap,
        captureWrap,
        cueEl,
      ),
    ),
  );
  host.appendChild(overlay);

  // --- helpers ---

  function persist(): void {
    if (session) saveFocusSession(session);
    else clearFocusSession();
  }

  function showFeedback(msg: string): void {
    captureFeedback = msg;
    capNote.textContent = msg;
    capNote.hidden = !msg;
    window.clearTimeout(feedbackTimer);
    if (msg) {
      feedbackTimer = window.setTimeout(() => {
        captureFeedback = '';
        capNote.hidden = true;
      }, 3000);
    }
  }

  function setCaptureMode(mode: '' | 'park' | 'step'): void {
    if (captureMode === mode) mode = '';
    if (!mode) blurActive();
    captureMode = mode;
    renderCapture();
    if (mode) {
      capInput.value = '';
      capInput.focus();
    }
  }

  function renderCapture(): void {
    const isBreak = !session || session.kind === 'break';
    const isCompleted = !!(session && session.completed);
    stepBtn.hidden = isBreak || isCompleted;
    if (captureMode === 'step' && stepBtn.hidden) captureMode = '';
    parkBtn.className = 'focus-cap-toggle' + (captureMode === 'park' ? ' on' : '');
    stepBtn.className = 'focus-cap-toggle' + (captureMode === 'step' ? ' on' : '');
    capForm.hidden = !captureMode;
    if (captureMode === 'park') {
      capInput.placeholder = 'Park a thought to Inbox…';
      capInput.setAttribute('aria-label', 'Park thought to Inbox');
    } else if (captureMode === 'step') {
      capInput.placeholder = session && session.kind === 'project' ? 'Add a task to this project…' : 'Add a next step (subtask)…';
      capInput.setAttribute('aria-label', 'Add next step');
    }
    capSubmit.disabled = captureBusy;
    capSubmit.textContent = captureBusy ? 'Adding…' : 'Add';
    capNote.textContent = captureFeedback;
    capNote.hidden = !captureFeedback;
  }

  function refreshClockOnly(): void {
    if (!session) return;
    const now = Date.now();
    const res = tickTimer(session, now);
    const changed = res.session !== session;
    session = res.session;
    const text = formatTimer(res.remainingMs);
    timerEl.textContent = text;
    barTime.textContent = session.finished ? '00:00 · Done' : text;
    bar.className = 'focus-bar' + (session.running ? ' running' : '') + (session.finished ? ' finished' : '');
    if (res.justFinished) {
      persist();
      playChime();
      renderFull();
    } else if (changed) {
      persist();
      renderFull();
    }
  }

  function renderItems(): void {
    clear(itemsList);
    if (!session || session.kind === 'break') {
      itemsWrap.hidden = true;
      return;
    }
    let listEntries: Array<{ item: Item; depth: number; canFocus: boolean }> = [];
    let extraCount = 0;

    if (session.kind === 'task') {
      const subs = collectSubtasks(engine.state, engine.hidden, session.targetId);
      for (const s of subs) listEntries.push({ item: s.item, depth: s.depth, canFocus: false });
      itemsHeading.textContent = 'Subtasks';
    } else if (session.kind === 'project') {
      const rows = projectRows(engine.state, engine.hidden, session.targetId);
      const taskRows: Array<{ item: Item; depth: number }> = [];
      for (const r of rows) {
        if (r.kind === 'task') taskRows.push({ item: r.item, depth: r.depth });
      }
      const total = taskRows.length;
      const limit = Math.min(total, CHECKIN_LIMIT);
      for (let i = 0; i < limit; i++) {
        listEntries.push({ item: taskRows[i].item, depth: taskRows[i].depth, canFocus: true });
      }
      extraCount = total - limit;
      itemsHeading.textContent = total ? 'Top tasks' : 'No uncompleted tasks in this project';
    }

    if (!listEntries.length && session.kind === 'task') {
      itemsWrap.hidden = true;
      return;
    }
    itemsWrap.hidden = false;
    itemsHeading.hidden = false;

    for (const entry of listEntries) {
      const it = entry.item;
      const done = !!engine.completing[it.id];
      const text = plainText(it.content);
      const row = h(
        'div',
        { class: 'focus-sub-item p' + (5 - it.priority) + (done ? ' done' : '') },
        h(
          'button',
          { class: 'check', type: 'button', 'data-f-check': it.id, 'aria-label': 'Complete: ' + text },
          h('span', { class: 'ring' }),
        ),
        h('div', { class: 'focus-sub-text' }, text),
        entry.canFocus
          ? h('button', {
              class: 'focus-btn',
              type: 'button',
              'data-f-focus': it.id,
              'aria-label': 'Focus: ' + text,
            }, '\u25B6\uFE0E')
          : null,
      );
      if (entry.depth) row.style.paddingLeft = entry.depth * 24 + 'px';
      itemsList.appendChild(row);
    }

    if (extraCount > 0) {
      itemsMore.textContent = '+ ' + extraCount + ' more in project';
      itemsMore.hidden = false;
    } else {
      itemsMore.hidden = true;
    }
  }

  function renderFull(): void {
    if (!session) {
      overlay.hidden = true;
      bar.hidden = true;
      return;
    }
    // Keep live task/project title & description synced with engine.state.
    let liveTitle = session.title;
    let liveContext = session.context;
    let liveDesc = '';
    let dotColor = '';
    let taskMissing = false;

    if (session.kind === 'task') {
      const it = engine.state.items[session.targetId];
      if (it) {
        liveTitle = plainText(it.content);
        liveDesc = it.description || '';
        const p = engine.state.projects[it.project_id];
        if (p) {
          liveContext = p.inbox_project ? 'Inbox' : p.name;
          dotColor = colorHex(p.color);
        }
        session.title = liveTitle;
        session.context = liveContext;
      } else {
        taskMissing = true;
      }
    } else if (session.kind === 'project') {
      const p = engine.state.projects[session.targetId];
      if (p) {
        liveTitle = p.inbox_project ? 'Inbox' : p.name;
        liveContext = 'Project Check-In';
        dotColor = colorHex(p.color);
        session.title = liveTitle;
      }
    }

    // Update minimized bar
    barTitle.textContent = liveTitle;
    const rem = getRemainingMs(session, Date.now());
    const formatted = formatTimer(rem);
    barTime.textContent = session.finished ? '00:00 · Done' : formatted;
    bar.className = 'focus-bar' + (session.running ? ' running' : '') + (session.finished ? ' finished' : '');
    bar.hidden = !session.minimized;
    overlay.hidden = session.minimized;

    if (session.minimized) return;

    // Eyebrow
    clear(eyebrow);
    if (dotColor) eyebrow.appendChild(dot(dotColor));
    eyebrow.appendChild(document.createTextNode(liveContext || 'Focus'));

    titleEl.textContent = liveTitle;
    if (liveDesc) {
      descEl.textContent = liveDesc;
      descEl.hidden = false;
    } else {
      descEl.hidden = true;
    }

    // Timer
    timerEl.textContent = formatted;
    timerEl.className = 'focus-clock' + (session.finished ? ' finished' : session.running ? ' running' : '');

    // Preset chips
    const activeMins = Math.round(session.durationMs / 60000);
    for (const b of presetButtons) {
      const m = Number(b.getAttribute('data-f-mins'));
      const on = m === activeMins && !session.completed;
      b.className = 'focus-preset' + (on ? ' on' : '');
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    presetsRow.hidden = session.kind === 'break' || session.completed;

    // Controls
    startPauseBtn.textContent = session.running ? 'Pause' : session.finished ? 'Restart' : 'Start';
    completeBtn.hidden = session.kind !== 'task' || session.completed || taskMissing;
    controlsRow.hidden = session.completed || session.finished;

    // Completion / timer-up banner
    if (session.completed) {
      bannerBox.hidden = false;
      bannerBox.className = 'focus-banner done-state';
      bannerTitle.textContent = 'Done! Nice work.';
      bannerBreakBtn.hidden = false;
      bannerPlus5Btn.hidden = true;
    } else if (session.finished) {
      bannerBox.hidden = false;
      bannerBox.className = 'focus-banner time-up';
      bannerTitle.textContent = session.kind === 'break' ? 'Break finished — ready when you are.' : 'Time’s up! Take a short break or keep going.';
      bannerBreakBtn.hidden = session.kind === 'break';
      bannerPlus5Btn.hidden = false;
    } else {
      bannerBox.hidden = true;
    }

    renderItems();
    renderCapture();
  }

  function ensureTicker(): void {
    if (session && !tickInterval) {
      tickInterval = window.setInterval(refreshClockOnly, 1000);
    } else if (!session && tickInterval) {
      window.clearInterval(tickInterval);
      tickInterval = 0;
    }
  }

  function closeOverlay(): void {
    blurActive();
    captureMode = '';
    captureFeedback = '';
    session = null;
    persist();
    ensureTicker();
    renderFull();
  }

  function minimizeOverlay(): void {
    if (!session) return;
    blurActive();
    captureMode = '';
    session = Object.assign({}, session, { minimized: true });
    persist();
    renderFull();
  }

  function reopenOverlay(): void {
    if (!session) return;
    session = Object.assign({}, session, { minimized: false });
    persist();
    refreshClockOnly();
    renderFull();
  }

  function openTask(taskId: string): void {
    const it = engine.state.items[taskId];
    if (!it) return;
    // If already focusing this task (e.g. minimized), reopen without losing timer.
    if (session && session.kind === 'task' && session.targetId === taskId && !session.completed) {
      reopenOverlay();
      return;
    }
    const p = engine.state.projects[it.project_id];
    const ctx = p ? (p.inbox_project ? 'Inbox' : p.name) : 'Focus';
    captureMode = '';
    captureFeedback = '';
    session = createFocusSession('task', taskId, plainText(it.content), ctx);
    persist();
    ensureTicker();
    renderFull();
  }

  function openProject(projectId: string): void {
    const p = engine.state.projects[projectId];
    if (!p) return;
    if (session && session.kind === 'project' && session.targetId === projectId) {
      reopenOverlay();
      return;
    }
    captureMode = '';
    captureFeedback = '';
    session = createFocusSession('project', projectId, p.inbox_project ? 'Inbox' : p.name, 'Project Check-In');
    persist();
    ensureTicker();
    renderFull();
  }

  // --- events ---

  bar.addEventListener('click', () => {
    reopenOverlay();
  });

  overlay.addEventListener('click', (e) => {
    if (!session) return;

    const checkBtn = closest(e.target, '[data-f-check]');
    if (checkBtn) {
      const id = checkBtn.getAttribute('data-f-check');
      if (id) engine.complete(id);
      return;
    }

    const focusTaskBtn = closest(e.target, '[data-f-focus]');
    if (focusTaskBtn) {
      const id = focusTaskBtn.getAttribute('data-f-focus');
      if (id) openTask(id);
      return;
    }

    const presetBtn = closest(e.target, '[data-f-mins]');
    if (presetBtn) {
      const mins = Number(presetBtn.getAttribute('data-f-mins'));
      if (mins > 0) {
        session = setDuration(session, mins * 60 * 1000);
        persist();
        renderFull();
      }
      return;
    }

    const act = closest(e.target, '[data-f]');
    if (!act) return;
    const action = act.getAttribute('data-f');
    const now = Date.now();
    switch (action) {
      case 'toggle':
        if (session.running) {
          session = pauseTimer(session, now);
        } else {
          unlockAudio();
          session = startTimer(session, now);
        }
        persist();
        renderFull();
        break;
      case 'reset':
        session = resetTimer(session);
        persist();
        renderFull();
        break;
      case 'plus5':
        unlockAudio();
        session = extendTimer(session, FIVE_MIN_MS, now);
        persist();
        renderFull();
        break;
      case 'complete':
        if (session.kind === 'task' && session.targetId) {
          blurActive();
          captureMode = '';
          engine.complete(session.targetId);
          session = Object.assign({}, pauseTimer(session, now), { completed: true });
          persist();
          renderFull();
        }
        break;
      case 'break':
        unlockAudio();
        blurActive();
        captureMode = '';
        captureFeedback = '';
        session = startBreakSession(now, BREAK_MS);
        persist();
        ensureTicker();
        renderFull();
        break;
      case 'minimize':
        minimizeOverlay();
        break;
      case 'exit':
        closeOverlay();
        break;
      case 'cap-park':
        setCaptureMode('park');
        break;
      case 'cap-step':
        setCaptureMode('step');
        break;
      case 'cap-close':
        setCaptureMode('');
        break;
    }
  });

  capForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!session || captureBusy) return;
    const text = trim(capInput.value);
    if (!text) {
      capInput.focus();
      return;
    }
    const mode = captureMode;
    captureBusy = true;
    renderCapture();

    let p: Promise<void>;
    if (mode === 'park') {
      const inbox = inboxProject(engine.state);
      p = engine.add(text, { projectId: inbox ? inbox.id : undefined, today: false });
    } else if (session.kind === 'task') {
      const focused = engine.state.items[session.targetId];
      const projId = focused ? focused.project_id : (inboxProject(engine.state) ? (inboxProject(engine.state) as { id: string }).id : '');
      p = engine.addChild(focused ? focused.id : null, projId, text);
    } else {
      p = engine.addChild(null, session.targetId, text);
    }

    p.then(
      () => {
        captureBusy = false;
        capInput.value = '';
        blurActive();
        captureMode = '';
        showFeedback(mode === 'park' ? 'Parked to Inbox.' : 'Added next step.');
        renderFull();
      },
      () => {
        captureBusy = false;
        showFeedback('Couldn’t save — check connection.');
        renderCapture();
      },
    );
  });

  function onWake(): void {
    if (document.visibilityState !== 'hidden') refreshClockOnly();
  }

  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('pageshow', refreshClockOnly);

  // Restore persisted focus session (tl:focus) if one was active/paused before reload.
  const saved = loadFocusSession();
  if (saved) {
    const res = tickTimer(saved, Date.now());
    session = res.session;
    persist();
    ensureTicker();
    renderFull();
  }

  return {
    bar,
    openTask,
    openProject,
    syncView: () => {
      if (session) renderFull();
    },
    isOpen: () => !!(session && !session.minimized),
    destroy: () => {
      window.clearInterval(tickInterval);
      window.clearTimeout(feedbackTimer);
      tickInterval = 0;
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('pageshow', refreshClockOnly);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (bar.parentNode) bar.parentNode.removeChild(bar);
    },
  };
}
