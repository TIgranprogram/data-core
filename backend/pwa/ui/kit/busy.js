/**
 * Индикатор работы — один на приложение (ОШ2.5, DESIGN §4 «Загрузка и сбой»):
 *   busyBlock('склад')        → «Загружаю склад…» в блоке; через 10 с — «Долго…» и «Повторить» (если передан retry);
 *   failBlock(e, retry)       → карточка-уведомление «Не загрузилось / причина» + «Повторить» — фоновая ошибка в месте блока, без всплывашки (и запись в колокольчик);
 *   busyBtn(btn, 'Сохраняю…') → кнопка заблокирована, крутилка и подпись; через 10 с — «Долго… Сохраняю…»; вернуть — done().
 * tag/cls — чтобы встать в список (li) или таблицу (td) соседа.
 */
import { mark } from './mark.js';
import { h } from '../../core/dom.js';
import { errText } from './errors.js';
import { reportError } from '../../core/errors.js';
import { noticeCard } from '../notice-card.js';
import { addNotice } from '../notices.js';

const LONG_MS = 10000;
const retryBtn = (retry) => h('button', { type: 'button', class: 'btn btn-sm', onclick: retry }, 'Повторить');

export function busyBlock(what = '', { retry, tag = 'div', cls = 'state', signal } = {}) {
  const text = h('span', null, 'Загружаю' + (what ? ' ' + what : '') + '…');
  const el = mark(h(tag, { class: cls + ' is-loading', role: 'status', 'aria-live': 'polite' }, text), 'busyBlock');
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', cancel);
    if (!el.isConnected) return; // уже загрузилось — блок заменён
    text.textContent = 'Долго… сервер ещё отвечает.';
    if (retry) el.append(' ', retryBtn(retry));
  }, LONG_MS);
  const cancel = () => clearTimeout(timer);
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  return el;
}

export function failBlock(e, retry, { tag = 'div', cls = 'state', text = 'Не загрузилось', report = true } = {}) {
  // 2026-10-25: сбой в блоке («Форма не открылась» и т. п.) — тоже на сервер, иначе его не видно в «ошибках с сайта» (повтор того же err не шлётся)
  // тот же вид, что уведомление (DESIGN §4 «Уведомление»), но на месте блока; в историю колокольчика — одна запись на тот же текст за минуту
  const why = errText(e);
  if (report) {
    reportError(e, { kind: 'background', action: text });
    addNotice({ id: `f:${text}|${why}`, text, sub: why, tone: 'error', once: 60000 });
  }
  return mark(h(tag, { class: cls + ' is-failed' },
    noticeCard({ tone: 'error', title: text, sub: why, actions: retry ? [{ label: 'Повторить', run: retry }] : null })), 'failBlock');
}

/** text=null — подпись не менять (только крутилка); delay — крутилка, если дольше (мгновенные действия без мигания). */
export function busyBtn(btn, text = 'Сохраняю…', { delay = 0 } = {}) {
  const kids = [...btn.childNodes];
  const wasDisabled = btn.disabled;
  btn.disabled = true;
  const on = () => { btn.classList.add('is-busy'); if (text) btn.textContent = text; };
  const t1 = delay ? setTimeout(on, delay) : (on(), 0);
  const t2 = setTimeout(() => { if (text) btn.textContent = 'Долго… ' + text; }, LONG_MS);
  return function done() {
    clearTimeout(t1); clearTimeout(t2);
    btn.classList.remove('is-busy');
    if (text) btn.replaceChildren(...kids);
    btn.disabled = wasDisabled;
  };
}
