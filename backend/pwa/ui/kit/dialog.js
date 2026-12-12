import { captureRequestSession, confirmPassword, session, setConfirmToken } from '../../core/api.js';
import { mark } from './mark.js';
import { h } from '../../core/dom.js';
import { isTopBodyLayer, mountBodyLayer } from './body-layer.js';

function tabStops(form) {
  const selector = 'button, input, select, textarea, a[href], summary, iframe, [tabindex], [contenteditable="true"]';
  return [...form.querySelectorAll(selector)].filter(el => el.tabIndex >= 0 && !el.matches(':disabled')
    && !el.closest('[inert]') && el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
}

/** Модальное окно. Возвращает Promise: значение из onOk или null при отмене. */
export function modal({ title, body, okText = 'OK', cancelText = 'Отмена', danger = false, wide = false, onOk, signal }) {
  const context = captureRequestSession();
  const closeSignal = signal ? AbortSignal.any([signal, context.signal]) : context.signal;
  if (closeSignal.aborted) return Promise.resolve(null);
  try { context.check(); }
  catch (error) {
    if (error?.sessionCancelled) return Promise.resolve(null);
    throw error;
  }
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const err = h('div', { class: 'form-error', hidden: true });
    const ok = h('button', { class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'), type: 'submit' }, okText);
    const form = h('form', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', tabindex: '-1' },
      h('div', { class: 'modal-head' }, h('h2', null, title)),
      h('div', { class: 'modal-body' }, err, body),
      h('div', { class: 'modal-foot' },
        cancelText ? h('button', { class: 'btn', type: 'button', onclick: () => done(null) }, cancelText) : null, ok));
    const back = mark(h('div', { class: 'modal-back', onmousedown: (e) => {
      if (e.target === back && isTopBodyLayer(back)) done(null);
    } }, form), 'modal');
    const isTop = () => isTopBodyLayer(back);
    const focusForm = () => form.focus({ preventScroll: true });
    const onFocus = (e) => { if (isTop() && !form.contains(e.target)) focusForm(); };
    const onKey = (e) => {
      if (!isTop()) return;
      if (e.key === 'Escape') {
        e.stopImmediatePropagation(); e.preventDefault(); done(null);
      } else if (e.key === 'Tab') {
        const stops = tabStops(form);
        const active = document.activeElement;
        const edge = stops.at(e.shiftKey ? 0 : -1);
        if (stops.includes(active) && active !== edge) return;
        e.stopImmediatePropagation(); e.preventDefault();
        (stops.at(e.shiftKey ? -1 : 0) || form).focus();
      } else if ((e.key === 'Enter' || e.key === ' ') &&
        (!form.contains(document.activeElement) || document.activeElement === form)) {
        e.stopImmediatePropagation(); e.preventDefault();
      }
    };
    const onAbort = () => done(null);
    function done(v) {
      if (!back.isConnected) return;
      const active = document.activeElement;
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus, true);
      closeSignal.removeEventListener('abort', onAbort);
      back.remove();
      resolve(v);
      if (context.signal.aborted || (active !== document.body && !back.contains(active)) || !opener?.isConnected) return;
      if (!opener.disabled) opener.focus({ preventScroll: true });
      else requestAnimationFrame(() => {
        if (!context.signal.aborted && document.activeElement === document.body && opener.isConnected) opener.focus({ preventScroll: true });
      });
    }
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!back.isConnected || closeSignal.aborted || ok.disabled) return;
      ok.disabled = true; err.hidden = true;
      try {
        context.check();
        const value = onOk ? await onOk(form) : true;
        context.check();
        done(value);
      } catch (ex) {
        if (ex?.sessionCancelled) done(null);
        else if (back.isConnected) { err.textContent = ex.message; err.hidden = false; ok.disabled = false; }
      }
    });
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus, true);
    closeSignal.addEventListener('abort', onAbort, { once: true });
    mountBodyLayer(back);
    focusForm(); // ИЗ-13: окно получает фокус, поле выбирает человек.
  });
}

/** Подтверждение: true/false. */
export async function confirmDlg(title, text, { okText = 'Да', danger = false, signal } = {}) {
  return !!(await modal({ title, body: h('p', { style: { whiteSpace: 'pre-line' } }, text), okText, danger, signal }));
}

/**
 * Пароль перед удалением/восстановлением (ТИ-4, Т-А2): админу не нужен, остальным — свой пароль.
 * POST /auth/confirm {password} → {token}; токен уходит заголовком X-Confirm-Token (core/api.js) только на время fn.
 * Возвращает результат fn или null, если человек отказался вводить пароль.
 */
export async function withConfirm(fn, { text = 'Удаление защищено: введите пароль, которым вы входите в программу. Отдельный пароль задавать не нужно.' } = {}) {
  const context = captureRequestSession();
  context.check();
  const requiresPassword = session.role !== 'admin';
  const token = requiresPassword ? await modal({
    title: 'Введите пароль', okText: 'Подтвердить',
    body: h('div', null, h('p', { class: 'muted' }, text),
      h('label', null, 'Пароль для входа в программу', h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true }))),
    onOk: async (form) => {
      const password = form.querySelector('input[name=password]').value;
      return confirmPassword(password);
    },
  }) : null;
  if (requiresPassword && !token) return null;
  context.check();
  const release = token ? setConfirmToken(token) : null;
  try { return await fn(); }
  finally {
    release?.();
    context.check();
  }
}
