import { h } from '../../core/dom.js';
import { actionText, errText, isFailure } from './errors.js';
import { confirmDlg } from './dialog.js';
import { readonlyGroup } from './readonly.js';
import { warnCard } from './warn-card.js';
import { toastError } from './toast.js';

const previous = new WeakMap();

function clearFieldError({ input, label, err }) {
  err.hidden = true;
  label.classList.remove('has-error');
  const control = input.el || input;
  const attributes = previous.get(control);
  if (!attributes) return;
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null) control.removeAttribute(name);
    else control.setAttribute(name, value);
  }
  previous.delete(control);
}

function showFieldError({ input, label, err }, message) {
  err.textContent = message;
  err.hidden = false;
  label.classList.add('has-error');
  const control = input.el || input;
  if (!control.getAttribute) return;
  if (!previous.has(control)) {
    previous.set(control, Object.fromEntries(['aria-invalid', 'aria-labelledby', 'aria-describedby']
      .map(name => [name, control.getAttribute(name)])));
  }
  const attributes = previous.get(control);
  const caption = label.querySelector(':scope > span')?.id;
  if (caption && !attributes['aria-labelledby'] && !control.hasAttribute('aria-label')) {
    control.setAttribute('aria-labelledby', caption);
  }
  if (err.id) {
    control.setAttribute('aria-describedby', [attributes['aria-describedby'], err.id].filter(Boolean).join(' '));
  }
  control.setAttribute('aria-invalid', 'true');
}

function markFormErrors(inputs, fields, open) {
  let first = null;
  for (const f of fields || []) {
    const field = inputs.get(f?.key);
    if (!field || field.f.type === 'hidden') continue;
    open(field);
    if (!field.label.getClientRects().length) continue;
    const empty = !String(field.input.value ?? '').trim();
    const message = typeof f.message === 'string' ? f.message.trim() : '';
    showFieldError(field, message || (empty && field.f.required ? 'Заполните поле' : 'Проверьте значение'));
    first ??= field;
  }
  if (!first) return false;
  first.label.scrollIntoView({ block: 'nearest' });
  if (first.input.focus && !(first.input.el || first.input).disabled) first.input.focus({ preventScroll: true });
  else {
    first.err.tabIndex = -1;
    first.err.focus({ preventScroll: true });
  }
  return true;
}

function revealSaveError(error) {
  error.setAttribute('role', 'alert');
  error.tabIndex = -1;
  error.scrollIntoView({ block: 'nearest' });
  error.focus({ preventScroll: true });
}

function showCardSaveError(form, box, error, action, onStale, ownFocus) {
  if (!error?.stale && Array.isArray(error?.fields) && error.fields.length && form.markErrors?.(error.fields)) return;
  box.textContent = isFailure(error) ? actionText(action, error) : 'Не сохранено: ' + errText(error);
  box.setAttribute('role', 'alert');
  box.hidden = false;
  if (error?.stale && onStale) {
    onStale();
    if (document.activeElement === box) return;
  }
  if (ownFocus && form.revealSaveError) form.revealSaveError(box);
  else revealSaveError(box);
}

function comparisonValue(value) {
  if (value == null) return '';
  if (['string', 'number', 'boolean'].includes(typeof value)) return String(value).trim().replace(/\r\n?/g, '\n');
}

/** Только обычные поля из отправленного запроса, доступные в свежей записи. */
function compareWriteFields(fields, initial, sent, fresh) {
  const facts = (fields || []).flatMap(field => {
    const { key, label, type } = field || {};
    if (typeof label !== 'string' || ['hidden', 'widget', 'photos'].includes(type) ||
        !Object.hasOwn(sent, key) || !Object.hasOwn(fresh, key)) return [];
    const previous = comparisonValue(initial[key]);
    const asked = comparisonValue(sent[key]);
    const current = comparisonValue(fresh[key]);
    return [previous, asked, current].includes(undefined) || asked === previous ? [] : [{ key, label, previous, asked, current }];
  });
  const comparable = new Set(facts.map(({ key }) => key));
  // expectedQty и подобные поля сравнения передают прежнее значение, а не правку.
  for (const { key, previous } of facts) {
    const expected = 'expected' + key[0].toUpperCase() + key.slice(1);
    if (Object.hasOwn(sent, expected) && comparisonValue(sent[expected]) === previous) comparable.add(expected);
  }
  const complete = facts.length > 0 && Object.keys(sent).every(key => comparable.has(key));
  return { facts, complete };
}

function showWriteOutcome(box, { error, message, facts = [], actions, checkedTitle }) {
  const values = readonlyGroup({ title: 'На сервере сейчас', rows: facts.map(({ label, current }) => [label, current || '—']) });
  const checked = checkedTitle && readonlyGroup({ title: checkedTitle, rows: facts.map(({ label, asked }) => [label, asked || '—']) });
  box.replaceChildren(warnCard({ tone: 'warn', title: errText(error), sub: message, actions }), ...[values, checked].filter(Boolean));
  box.hidden = false;
  box.tabIndex = -1;
  box.scrollIntoView({ block: 'nearest' });
  box.focus({ preventScroll: true });
}

function sameWriteBody(candidate, verified) {
  if (!candidate || Object.getPrototypeOf(candidate) !== Object.prototype) return false;
  const keys = Object.keys(candidate);
  return keys.length === Object.keys(verified).length && keys.every(key => Object.hasOwn(verified, key) && Object.is(candidate[key], verified[key]));
}

function handleWriteOutcome(box, { error, fields, initial, sent, recordId, writeScope, isActive, read, canLeave, open, retry, allowRetry, review }) {
  const verified = Object.freeze({ ...sent });
  const render = (message, facts, actions, checkedTitle) => showWriteOutcome(box, { error, message, facts, actions, checkedTitle });
  function active() {
    if (!isActive()) return false;
    try { writeScope.check(); return true; } catch { return false; }
  }
  async function check() {
    if (!active()) return;
    let fresh;
    try {
      fresh = await read();
    } catch (e) {
      if (active() && !e?.sessionCancelled) render('Проверка не удалась. ' + errText(e), [], [readAction]);
      return;
    }
    if (!active()) return;
    if (!fresh || String(fresh.id) !== String(recordId)) {
      render('Не удалось проверить эту запись. Повторите проверку позже.', [], [readAction]);
      return;
    }
    const result = review ? review.compare(fresh) : compareWriteFields(fields, initial, verified, fresh);
    const { facts, complete } = result;
    const savedValues = review ? result.savedValues : complete && facts.every(({ asked, current }) => asked === current);
    const mayRetry = review ? result.mayRetry : allowRetry && complete && facts.every(({ previous, current }) => previous === current);
    const openAction = { label: 'Открыть сохранённую карточку', run: async () => {
      if (active() && await canLeave() && active()) return open(fresh);
    } };
    const retryAction = mayRetry ? { label: 'Повторить сохранение', run: () => {
      if (!active()) return;
      return retry({
        matches: review?.matches || (candidate => sameWriteBody(candidate, verified)),
        changed: () => review
          ? render('Черновик изменился после проверки. Отмените правки, сделанные после проверки, или откройте сохранённую карточку.',
            facts, [readAction, openAction], 'Отправленные значения')
          : render('Черновик изменился после проверки. Верните проверенные значения для повтора или откройте карточку.',
            facts, actions, 'Проверенные значения'),
        failed: (failure) => {
          if (!active()) return;
          const message = failure?.status === 409
            ? 'Сервер отклонил повтор. Проверьте текущие значения на сервере.'
            : 'Повтор не подтверждён. Проверьте текущие значения на сервере.';
          render(message, [], [readAction]);
        },
      });
    } } : null;
    const actions = [openAction, retryAction];
    const message = savedValues ? 'Значения на сервере совпадают с отправленными. Откройте карточку, чтобы проверить запись.'
      : mayRetry ? 'На сервере пока прежние значения. Сравните их с введёнными перед повтором.'
      : 'Проверьте сохранённую карточку. Введённые данные пока остаются в форме.';
    render(message, facts, actions);
  }
  const readAction = { label: 'Проверить на сервере', run: check };
  render(read ? 'Проверьте, какие данные сохранились. Введённые значения остаются в форме.'
    : 'Перед повтором найдите результат в списке. Введённые значения остаются в форме до её закрытия.', [], read ? [readAction] : []);
}

function confirmClosingForm(form, cancel = false) {
  if (form?.writeOutcomeUnknown) {
    return confirmDlg('Закрыть форму?', 'Введённые данные исчезнут из формы. Перед повтором проверьте запись на сервере.', { okText: 'Закрыть форму' });
  }
  if (!form?.dirty()) return true;
  return cancel ? confirmDlg('Отменить изменения?', 'Введённые данные не сохранятся.', { okText: 'Да, отменить' })
    : confirmDlg('Выйти без сохранения?', 'Изменения в форме не сохранены.', { okText: 'Выйти' });
}

function cancelFormButton(form, { isActive, busy, setSaving, close }) {
  return h('button', { class: 'btn', type: 'button', onclick: async () => {
    if (!isActive() || busy()) return;
    if (form.readonly && form.beforeClose) {
      setSaving(true);
      try { await form.beforeClose(); }
      catch (e) { toastError(e, 'сохранить'); return; }
      finally { setSaving(false); }
    }
    if (!isActive() || !(await confirmClosingForm(form, true)) || !isActive()) return;
    return close();
  } }, 'Отмена');
}

// «Требуют заполнения»: подсветить и раскрыть указанное поле.
function markFill(body, key) {
  const input = body.querySelector('[name="' + key + '"]');
  const label = input?.closest('.field');
  if (!label) { body.prepend(h('div', { class: 'fill-note' }, 'Это поле здесь не заполняется — посмотрите подсказку в списке «Требуют заполнения».')); return; }
  label.closest('.closed')?.classList.remove('closed');
  label.classList.add('fill-here');
  body.prepend(h('div', { class: 'fill-note' }, 'Заполните: ', h('b', null, (label.querySelector('span')?.textContent || '').replace(/\s*\*$/, '')), ' — поле подсвечено. Затем «Сохранить».'));
  label.scrollIntoView({ block: 'center' });
  setTimeout(() => input.focus(), 50);
}

// Внутренние операции формы и карточки. Публичный интерфейс остаётся в buildForm.
export default { clearFieldError, showFieldError, markFormErrors, revealSaveError, showCardSaveError, handleWriteOutcome, confirmClosingForm, cancelFormButton, markFill };
