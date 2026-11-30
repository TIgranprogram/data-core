import { buildForm, button, hint, stack } from '../../ui/kit/index.js';
import { sideForm } from './book-template-edit.js';
import { createBookDraft } from './create-book-draft.js';
import { pendingBookIssue } from './book-issue.js';
import { toast } from '../../ui/kit/toast.js';

/** Подстановка видимого названия позиции меняет только открытое поле. */
export function orderNameButton(position, name, input, selection, fill) {
  input.addEventListener('input', () => { delete selection.nameSource; });
  const title = position?.title?.trim();
  if (!title || title === name) return null;
  return button({ label: 'Взять из позиции заказа', title, kind: 'ghost', size: 'S', onClick: () => {
    fill(title);
    selection.nameSource = 'orderLine';
  } });
}

/** Название из образца сохраняется при создании экземпляра, до присвоения номера. */
function openSampleName(slot, template, position, { creationKey, isCurrent, show, finish }) {
  const label = 'Название в этом паспорте';
  const form = buildForm([{ key: 'name', label, type: 'textarea', rows: 2, wide: true, required: true }], { name: template.document.name || '' });
  const selection = {};
  const fromOrder = orderNameButton(position, template.document.name, form.el, selection, title => { form.set('name', title); form.focus(); });
  let requested;
  let supplierOrgId = position?.supplierOrgId;
  sideForm(slot, {
    title: label, form, okLabel: 'Сохранить в этом паспорте', leaveMessage: 'В названии есть несохранённая правка.',
    extra: stack(fromOrder, hint('При сохранении откроется отдельный паспорт. Новый черновик получит номер при выпуске.')),
    changed: form.dirty, confirm: true,
    save: async ({ name }) => {
      requested = name.trim();
      if (!requested) throw new Error('Введите название для печати.');
      if (!isCurrent()) throw new Error('Позиция изменилась. Откройте паспорт заново.');
      if (position && (!position.incomeId || !position.salesOrderId)) throw new Error('Не определены заказ и позиция.');
      const scope = position ? { incomeId: position.incomeId, salesOrderId: position.salesOrderId } : { creationKey: creationKey() };
      const row = await createBookDraft({ presentationVersion: 1, variant: template.variant, productId: template.productId,
        ...scope, ...(supplierOrgId ? { supplierOrgId } : {}), name: requested, manualText: ['name'], ...selection }, isCurrent, id => { supplierOrgId = id; });
      if (!row) return false;
      if (!row.id) throw new Error('Сервер не вернул идентификатор паспорта. Повторите сохранение.');
      await show(row);
    },
    done: ({ saved }) => finish(saved ? requested : null, selection),
  });
  form.focus();
}

/** Редактор одного экземпляра. Стабильный ключ повторяет самостоятельное создание при потере ответа. */
export function bookNameOpener(S, { slot, position, instanceId, isCurrent, show, edit, closeForm }) {
  let key;
  return async () => {
    if (!S.template) { edit(); return; }
    const id = instanceId();
    if (id) { await show({ id }); edit(); return; }
    if (pendingBookIssue(S.template, position)) throw new Error('Сначала продолжите начатый выпуск паспорта.');
    openSampleName(slot, S.template, position, {
      creationKey: () => key ??= crypto.randomUUID(), isCurrent, show,
      finish: (requested, selection) => {
        closeForm();
        if (requested && requested !== S.r.name) {
          toast('Открыт существующий паспорт. Проверьте его название перед сохранением.');
          edit(requested, selection);
        }
      },
    });
  };
}
