/**
 * Перетаскивание карточки — единственное место для ВСЕХ досок (`ui/board.js`, `sections/design-data.js`): поменяли здесь — поменялись все.
 * Карточка «поднимается» и едет за курсором тенью, цель подсвечена (`.drop`). Мышь — после сдвига на 6 px;
 * палец — долгое нажатие 350 мс (раньше сдвинулся — это прокрутка). Esc — отмена. На телефоне и с клавиатуры
 * основной путь — меню «Статус», перетаскивание только дополнение.
 *
 * draggable(el, { canStart(), onDrop(target, el), targetSel, handleSel?, scroller?, scrollAxis?, canDrop?(target), sourceClass? }) → снять обработчики().
 *  handleSel — селектор области захвата внутри карточки.
 *  targetSel — селектор цели (`.col`), onDrop вызывается только если отпустили над целью.
 *  canDrop — можно ли бросить на эту цель (по умолчанию да; доска не принимает бросок в ту же колонку).
 *  scrollAxis — 'x' только горизонтальная автопрокрутка у краёв scroller (по умолчанию и по вертикали).
 *  sourceClass — что повесить на исходную карточку, пока тащат (по умолчанию `placeholder` — пунктир; для позиций слева `is-lifted` — приглушена).
 *  frame — компактная метка с рамками вместо копии карточки, { caption, source? }. source возвращает выделяемый узел.
 * Общие классы `drag-ghost`, `placeholder`, `drop`, `body.dragging` — правила в screens.css.
 */
export const MOUSE_PX = 6, TOUCH_PX = 8, HOLD_MS = 350;

/** Что делать на движении: мышь — старт после 6 px, палец до долгого нажатия сдвинулся больше 8 px — это прокрутка. */
export function dragStep({ touch, started, dist }) {
  if (started) return 'move';
  if (touch) return dist > TOUCH_PX ? 'cancel' : 'wait';
  return dist >= MOUSE_PX ? 'start' : 'wait';
}

let active = null;
let lastEnd = 0;
let lastSource = null;
const queue = [];

/** Идёт перетаскивание — перерисовку по `data-changed` откладываем (иначе карточка уедет из-под курсора). */
export const isDragging = () => !!active?.started;
/** Только что отпустили — клик по карточке не открывает панель. */
export const justDragged = () => Date.now() - lastEnd < 60;
/** Отложить fn до конца перетаскивания. pending также защищает область захвата между нажатием и началом движения. */
export function afterDrag(fn, { pending = false } = {}) { if (isDragging() || (pending && active)) queue.push(fn); else fn(); }
const flushDeferred = () => queue.splice(0).forEach((fn) => fn());

export function draggable(el, { canStart = () => true, canDrop = () => true, onDrop, onReject, targetSel, handleSel, scroller, scrollAxis, sourceClass = 'placeholder', frame }) {
  const setTarget = (node, marked) => {
    if (frame) node?.toggleAttribute('data-drag-frame-target', marked);
    else node?.classList.toggle('drop', marked);
  };
  const clickGuard = (e) => {
    if (lastSource !== el || !justDragged() || e.target.closest?.('button, a:not([data-drag-link]), input, select, textarea')) return;
    e.stopImmediatePropagation();
    e.preventDefault();
  };
  el.addEventListener('click', clickGuard, true);

  const moveGhost = (d, x, y, scroll = true) => {
    if (d.caption) {
      const { clientWidth, clientHeight } = document.documentElement;
      const left = Math.max(0, Math.min(x + 16, clientWidth - d.captionWidth - 8));
      const above = y > d.captionHeight + 10 ? y - d.captionHeight - 8 : y + 12;
      const top = Math.max(0, Math.min(above, clientHeight - d.captionHeight - 8));
      d.ghost.style.transform = 'translate(' + left + 'px, ' + top + 'px)';
    } else d.ghost.style.transform = `translate(${x - d.dx - d.left}px, ${y - d.dy - d.top}px) rotate(var(--drag-rotation, 2deg))`;
    let t = document.elementFromPoint(x, y)?.closest?.(targetSel) || null;
    d.rejected = t && !canDrop(t) ? t : null;
    if (d.rejected) t = null;
    if (d.over !== t) { setTarget(d.over, false); setTarget(t, true); d.over = t; }
    if (!scroll) return;
    const scrollNode = typeof scroller === 'function' ? scroller() : scroller;
    if (scrollNode) {
      const b = scrollNode.getBoundingClientRect();
      if (x > b.right - 60) scrollNode.scrollLeft += 18; else if (x < b.left + 60) scrollNode.scrollLeft -= 18;
      if (scrollAxis === 'x') return;
      if (y > b.bottom - 50) scrollNode.scrollTop += 14; else if (y < b.top + 50) scrollNode.scrollTop -= 14;
    }
  };
  const start = (d, e) => {
    const r = el.getBoundingClientRect();
    d.dx = d.x0 - r.left; d.dy = d.y0 - r.top; d.left = r.left; d.top = r.top;
    d.caption = frame?.caption || el.dataset.dragCaption;
    d.ghost = d.caption ? document.createElement('span') : el.cloneNode(true);
    d.ghost.classList.add('drag-ghost');
    if (d.caption) {
      d.ghost.classList.add('k-drag-caption');
      d.ghost.textContent = d.caption;
      d.ghost.setAttribute('aria-hidden', 'true');
    } else Object.assign(d.ghost.style, { width: r.width + 'px', left: r.left + 'px', top: r.top + 'px' });
    if (frame) d.ghost.setAttribute('data-drag-frame-preview', '');
    document.body.append(d.ghost);
    if (d.caption) { d.captionWidth = d.ghost.offsetWidth; d.captionHeight = d.ghost.offsetHeight; }
    if (frame) {
      d.source = frame.source?.() || el;
      d.source.setAttribute('data-drag-frame-source', '');
    } else el.classList.add(sourceClass);
    document.body.classList.add('dragging');
    d.started = true;
    // Захватываем указатель после порога, чтобы простой щелчок по ссылке остался щелчком.
    if (!d.touch && el.isConnected) {
      try { el.setPointerCapture(d.pointerId); } catch { /* событие уже завершилось */ }
    }
    if (navigator.vibrate && d.touch) navigator.vibrate(15);
    moveGhost(d, e.clientX, e.clientY);
  };
  const preventNative = e => e.preventDefault();
  const finish = (commit) => {
    const d = active; active = null;
    if (!d) return;
    clearTimeout(d.timer);
    document.removeEventListener('selectstart', preventNative, true);
    document.removeEventListener('dragstart', preventNative, true);
    window.removeEventListener('blur', onCancel);
    el.removeEventListener('lostpointercapture', onCancel);
    if (el.hasPointerCapture?.(d.pointerId)) el.releasePointerCapture(d.pointerId);
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onCancel);
    document.removeEventListener('keydown', onEsc, true);
    if (frame) {
      document.removeEventListener('pointerout', onExit, true);
    }
    if (!d.started) { flushDeferred(); return; }
    lastEnd = Date.now();
    lastSource = el;
    document.body.classList.remove('dragging');
    setTarget(d.over, false);
    const target = commit ? d.over : null;
    if (target || d.caption || frame) {
      d.ghost.remove();
      if (frame) d.source.removeAttribute('data-drag-frame-source');
      else el.classList.remove(sourceClass);
      try {
        if (target) onDrop(target, el);
        else if (commit && d.rejected) onReject?.(d.rejected);
      } finally { flushDeferred(); }
    } else {
      const r = el.getBoundingClientRect();
      d.ghost.style.transition = 'transform .16s ease';
      d.ghost.style.transform = `translate(${r.left - d.left}px, ${r.top - d.top}px)`;
      setTimeout(() => { d.ghost.remove(); el.classList.remove(sourceClass); flushDeferred(); }, 160);
      if (commit && d.rejected) onReject?.(d.rejected);
    }
  };
  function onMove(e) {
    const d = active;
    if (!d || e.pointerId !== d.pointerId) return;
    if (frame && (!insideViewport(e) || (!d.touch && e.buttons === 0))) { finish(false); return; }
    const dist = Math.hypot(e.clientX - d.x0, e.clientY - d.y0);
    const step = dragStep({ touch: d.touch, started: d.started, dist });
    if (step === 'cancel') { finish(false); return; }
    if (step === 'wait') return;
    e.preventDefault();
    if (step === 'start') start(d, e);
    else moveGhost(d, e.clientX, e.clientY);
  }
  const insideViewport = (e) => e.clientX >= 0 && e.clientY >= 0 &&
    e.clientX < document.documentElement.clientWidth && e.clientY < document.documentElement.clientHeight;
  const onUp = e => {
    if (!active || e.pointerId !== active.pointerId) return;
    if (active.started && insideViewport(e)) moveGhost(active, e.clientX, e.clientY, false);
    finish(insideViewport(e));
  };
  const onCancel = e => { if (e.pointerId == null || e.pointerId === active?.pointerId) finish(false); };
  const onExit = (e) => {
    if (e.pointerId === active?.pointerId && !e.relatedTarget) finish(false);
  };
  const onEsc = (e) => { if (e.key === 'Escape' && active?.started) { e.stopPropagation(); finish(false); } };

  const down = (e) => {
    e.stopPropagation(); // вложенные перетаскиваемые (позиция внутри карточки заказа) не мешают друг другу
    if (active || !canStart() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (lastSource === el) lastSource = null;
    if (handleSel && !e.target.closest?.(handleSel)) return;
    if (e.target.closest?.('button, a:not([data-drag-link]), input, select, textarea, [contenteditable=true], [role=separator]')) return;
    if (!handleSel && e.target.closest?.('summary')) return; // summary перетаскивается только через явную ручку
    const d = { over: null, started: false, x0: e.clientX, y0: e.clientY, pointerId: e.pointerId, touch: e.pointerType !== 'mouse', ghost: null };
    active = d;
    if (d.touch) d.timer = setTimeout(() => { if (active === d && !d.started) start(d, { clientX: d.x0, clientY: d.y0 }); }, HOLD_MS);
    document.addEventListener('pointermove', onMove, { passive: false });
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
    document.addEventListener('keydown', onEsc, true);
    if (!d.touch) {
      // До первого движения браузер уже может начать выделять текст или тянуть картинку.
      document.addEventListener('selectstart', preventNative, true);
      document.addEventListener('dragstart', preventNative, true);
      el.addEventListener('lostpointercapture', onCancel);
    }
    window.addEventListener('blur', onCancel);
    if (frame) document.addEventListener('pointerout', onExit, true);
  };
  const touchMove = (e) => { if (active?.started) e.preventDefault(); };
  const ctx = (e) => { if (active) e.preventDefault(); };
  el.addEventListener('pointerdown', down);
  el.addEventListener('touchmove', touchMove, { passive: false });
  el.addEventListener('contextmenu', ctx);
  return () => {
    el.removeEventListener('click', clickGuard, true);
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('touchmove', touchMove);
    el.removeEventListener('contextmenu', ctx);
  };
}
