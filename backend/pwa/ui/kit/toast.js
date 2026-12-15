import { mark } from './mark.js';
import { h } from '../../core/dom.js';
import { actionText, isFailure } from './errors.js';
import { noticeCard, splitReason } from '../notice-card.js';
import { addNotice } from '../notices.js';
import { reportError } from '../../core/errors.js';

/**
 * Всплывающее сообщение — тот же вид, что строка в колокольчике (DESIGN §4 «Уведомление»).
 * undo — кнопка «Отменить» (CANON §2 «Удаление»), 10 секунд. tone: 'success' | 'error' | 'warn' | 'info'
 * (по умолчанию: error → «ошибка», с actions → «сообщение», иначе «успех»); sub — вторая строка (причина);
 * notice: false — не записывать в историю; passThrough — пропустить указатель для сообщений без действий.
 */
export function toast(text, { error = false, undo, ms, actions, tone, sub, notice, passThrough } = {}) {
  let box = document.querySelector('.toasts');
  if (!box) { box = h('div', { class: 'toasts', 'aria-live': 'polite' }); document.body.append(box); }
  const tn = tone || (error ? 'error' : actions ? 'info' : 'success');
  let title = String(text ?? ''), reason = sub;
  if (!reason && tn === 'error') ({ title, sub: reason } = splitReason(title));
  const close = () => t.remove();
  const acts = [];
  if (undo) acts.push({ label: 'Отменить', run: async () => { close(); await undo(); } });
  // actions — кнопки-предложения (SK-7b: «Посмотреть» / «Не сейчас»), закрывают сообщение
  for (const a of actions || []) acts.push({ label: a.label, run: async () => { close(); await a.run?.(); } });
  const t = mark(noticeCard({ tone: tn, title, sub: reason, actions: acts, cls: 'toast' }), 'toast');
  if (passThrough && !acts.length) t.dataset.pointerThrough = '';
  box.append(t);
  try { liftOverFoot(box); } catch { /* нет окна (тесты) — место из CSS */ }
  setTimeout(close, ms ?? (actions ? 20000 : undo ? 10000 : tn === 'error' ? 6000 : 3500));
  // история: кроме «Готовлю…» и явного notice:false; отмену (undo) в историю не кладём — её уже нет
  if (notice !== false && !/…\s*$/.test(title)) {
    const first = (actions || [])[0];
    addNotice({ id: `t:${tn}:${title}|${reason || ''}`, text: title, sub: reason, tone: tn, once: 60000,
      ...(first ? { action: { label: first.label, run: first.run || (() => {}) }, persist: true } : {}) });
  }
  return close; // долгое действие: toast('Готовлю…', { ms: … }) — закрыть, когда готово
}

/**
 * Обход 15.11: на телефоне сообщение ложилось на «Создать» в нижней строке открытой панели.
 * Видимая нижняя строка панели (.drawer-foot) у низа экрана — сообщения встают над ней; нет — обычное место из CSS.
 */
function liftOverFoot(box, doc = document, vh = window.innerHeight) {
  const foot = [...doc.querySelectorAll('.drawer-foot')].map((f) => f.getBoundingClientRect()).find((r) => r.height > 0 && r.bottom >= vh - 2 && r.top < vh);
  box.style.bottom = foot ? `${Math.round(vh - foot.top + 8)}px` : '';
}

// ОШ: текст — по-русски (внутренние ошибки — общим текстом); action — «Не удалось <действие>: …» (ОШ2.4).
// Одинаковые подряд: сбой (сеть, 5xx, код) — один раз в 30 с; ответ сервера («Укажите…») — в 4 с, чтобы повторное нажатие не было «тишиной».
const lastShown = new Map();
export const toastError = (e, action) => {
  if (e?.sessionCancelled || e?.viewAs) return;
  reportError(e, { action: typeof action === 'string' ? action : undefined });
  const t = actionText(typeof action === 'string' ? action : '', e);
  const gap = isFailure(e) ? 30000 : 4000;
  if (Date.now() - (lastShown.get(t) || 0) < gap) return;
  lastShown.set(t, Date.now());
  toast(t, { error: true });
};
