import { actionText, errText, isFailure } from './errors.js';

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

// Внутренние операции формы и карточки. Публичный интерфейс остаётся в buildForm.
export default { clearFieldError, showFieldError, markFormErrors, revealSaveError, showCardSaveError };
