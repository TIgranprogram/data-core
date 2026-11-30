import { confirmPassword, session, setConfirmToken } from '../../core/api.js';
import { mark } from './mark.js';
import { h } from '../../core/dom.js';

/** Модальное окно. Возвращает Promise: значение из onOk или null при отмене. */
export function modal({ title, body, okText = 'OK', cancelText = 'Отмена', danger = false, wide = false, onOk }) {
  return new Promise((resolve) => {
    const err = h('div', { class: 'form-error', hidden: true });
    const ok = h('button', { class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'), type: 'submit' }, okText);
    const form = h('form', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'modal-head' }, h('h2', null, title)),
      h('div', { class: 'modal-body' }, err, body),
      h('div', { class: 'modal-foot' },
        cancelText ? h('button', { class: 'btn', type: 'button', onclick: () => done(null) }, cancelText) : null, ok));
    const back = mark(h('div', { class: 'modal-back', onmousedown: (e) => { if (e.target === back) done(null); } }, form), 'modal');
    const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); done(null); } }; // Escape закрывает только окно, не панель под ним (ИИ-тестировщик 15.11: окно печати закрывало и заказ)
    function done(v) { document.removeEventListener('keydown', onKey, true); back.remove(); resolve(v); }
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      ok.disabled = true; err.hidden = true;
      try { done(onOk ? await onOk(form) : true); }
      catch (ex) { err.textContent = ex.message; err.hidden = false; ok.disabled = false; }
    });
    document.addEventListener('keydown', onKey, true);
    document.body.append(back);
    // ИЗ-13: без автофокуса на поле при открытии окна (Esc — обработчик выше)
  });
}

/** Подтверждение: true/false. */
export async function confirmDlg(title, text, { okText = 'Да', danger = false } = {}) {
  return !!(await modal({ title, body: h('p', { style: { whiteSpace: 'pre-line' } }, text), okText, danger }));
}

/**
 * Пароль перед удалением/восстановлением (ТИ-4, Т-А2): админу не нужен, остальным — свой пароль.
 * POST /auth/confirm {password} → {token}; токен уходит заголовком X-Confirm-Token (core/api.js) только на время fn.
 * Возвращает результат fn или null, если человек отказался вводить пароль.
 */
export async function withConfirm(fn, { text = 'Удаление защищено: введите пароль, которым вы входите в программу. Отдельный пароль задавать не нужно.' } = {}) {
  if (session.role === 'admin') return fn();
  const token = await modal({
    title: 'Введите пароль', okText: 'Подтвердить',
    body: h('div', null, h('p', { class: 'muted' }, text),
      h('label', null, 'Пароль для входа в программу', h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true }))),
    onOk: async (form) => {
      const password = form.querySelector('input[name=password]').value;
      return confirmPassword(password);
    },
  });
  if (!token) return null;
  setConfirmToken(token);
  try { return await fn(); } finally { setConfirmToken(null); }
}
