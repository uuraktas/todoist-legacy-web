// Hold-and-drag a task onto another day (Today and Upcoming views). Touch events only: Safari 12
// has no Pointer Events. A hold of HOLD_MS without moving starts the drag; moving earlier is a
// normal scroll. The list auto-scrolls when the finger is near the top or bottom edge.
import { closest } from './dom.ts';

const HOLD_MS = 450;
const MOVE_TOLERANCE = 10;
const EDGE = 70;
const MAX_SCROLL_STEP = 16;

export interface DayDragOptions {
  list: HTMLElement;
  scroller: HTMLElement;
  /** Whether dragging is allowed in the current view. */
  enabled: () => boolean;
  onDrop: (taskId: string, day: string) => void;
}

export interface DayDrag {
  /** True just after a drag ended, so the click that may follow doesn't open the editor. */
  justDragged(): boolean;
}

/** The day header a point belongs to: the nearest date header at or above the row under it. */
function dayHeaderAt(list: HTMLElement, x: number, y: number): HTMLElement | null {
  const el = document.elementFromPoint(x, y);
  let row = closest(el, '.task, .sect');
  if (!row || row.parentNode !== list) return null;
  while (row) {
    if (row.classList.contains('sect')) {
      return row.getAttribute('data-day') ? row : null; // "Overdue" is not a drop target
    }
    row = row.previousElementSibling as HTMLElement | null;
  }
  return null;
}

export function enableDayDrag(opts: DayDragOptions): DayDrag {
  const list = opts.list;
  const scroller = opts.scroller;
  let holdTimer = 0;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let source: HTMLElement | null = null;
  let ghost: HTMLElement | null = null;
  let ghostTop = 0;
  let grabOffset = 0;
  let target: HTMLElement | null = null;
  /** "→ Fri 4 Dec" on the dragged copy: the finger and the copy hide the highlighted header. */
  let hint: HTMLElement | null = null;
  let dragging = false;
  let raf = 0;
  let suppressUntil = 0;

  const setTarget = (t: HTMLElement | null) => {
    if (t === target) return;
    if (target) target.classList.remove('drop-target');
    target = t;
    if (target) target.classList.add('drop-target');
    if (hint) {
      hint.textContent = target ? '→ ' + (target.textContent || '') : 'Drop on a day';
      hint.className = 'drop-hint' + (target ? ' on' : '');
    }
  };

  const cancelHold = () => {
    window.clearTimeout(holdTimer);
    holdTimer = 0;
  };

  const autoScroll = () => {
    raf = 0;
    if (!dragging) return;
    const r = scroller.getBoundingClientRect();
    let step = 0;
    if (lastY < r.top + EDGE) step = -MAX_SCROLL_STEP * Math.min(1, (r.top + EDGE - lastY) / EDGE);
    else if (lastY > r.bottom - EDGE) step = MAX_SCROLL_STEP * Math.min(1, (lastY - (r.bottom - EDGE)) / EDGE);
    if (step) {
      scroller.scrollTop += step;
      setTarget(dayHeaderAt(list, lastX, lastY));
      raf = window.requestAnimationFrame(autoScroll);
    }
  };

  const move = (x: number, y: number) => {
    lastX = x;
    lastY = y;
    if (ghost) {
      const dy = y - grabOffset - ghostTop;
      ghost.style.webkitTransform = 'translate3d(0,' + dy + 'px,0)';
      ghost.style.transform = 'translate3d(0,' + dy + 'px,0)';
    }
    setTarget(dayHeaderAt(list, x, y));
    if (!raf) raf = window.requestAnimationFrame(autoScroll);
  };

  const begin = () => {
    holdTimer = 0;
    if (!source || !source.parentNode) return;
    dragging = true;
    const rect = source.getBoundingClientRect();
    ghostTop = rect.top;
    grabOffset = startY - rect.top;
    ghost = source.cloneNode(true) as HTMLElement;
    ghost.className += ' drag-ghost';
    ghost.style.top = rect.top + 'px';
    ghost.style.left = rect.left + 'px';
    ghost.style.width = rect.width + 'px';
    hint = document.createElement('div');
    hint.className = 'drop-hint';
    hint.textContent = 'Drop on a day';
    const body = ghost.querySelector('.body');
    (body || ghost).appendChild(hint);
    document.body.appendChild(ghost);
    source.classList.add('drag-src');
    move(startX, startY);
  };

  const finish = (drop: boolean) => {
    cancelHold();
    if (!dragging) {
      source = null;
      return;
    }
    dragging = false;
    if (raf) window.cancelAnimationFrame(raf);
    raf = 0;
    const id = source ? source.getAttribute('data-id') : null;
    const day = target ? target.getAttribute('data-day') : null;
    if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
    ghost = null;
    hint = null;
    if (source) source.classList.remove('drag-src');
    source = null;
    setTarget(null);
    suppressUntil = Date.now() + 400;
    if (drop && id && day) opts.onDrop(id, day);
  };

  list.addEventListener('touchstart', (e: TouchEvent) => {
    if (e.touches.length !== 1 || !opts.enabled()) return finish(false);
    const row = closest(e.target, '.task');
    if (!row || closest(e.target, '.check, .focus-btn')) return;
    source = row;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    cancelHold();
    holdTimer = window.setTimeout(begin, HOLD_MS);
  }, { passive: true });

  // Non-passive on the list itself (iOS makes document-level touch listeners passive), so a
  // drag can stop the list from scrolling.
  list.addEventListener('touchmove', (e: TouchEvent) => {
    const t = e.touches[0];
    if (dragging) {
      e.preventDefault();
      move(t.clientX, t.clientY);
    } else if (holdTimer && (Math.abs(t.clientX - startX) > MOVE_TOLERANCE || Math.abs(t.clientY - startY) > MOVE_TOLERANCE)) {
      cancelHold(); // it's a scroll
    }
  }, { passive: false });

  list.addEventListener('touchend', (e: TouchEvent) => {
    if (dragging) e.preventDefault(); // no click after a drop
    finish(true);
  }, { passive: false });
  list.addEventListener('touchcancel', () => finish(false), { passive: true });

  return {
    justDragged: () => dragging || Date.now() < suppressUntil,
  };
}
