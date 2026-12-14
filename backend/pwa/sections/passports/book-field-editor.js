import { h } from '../../core/dom.js';
import { button, select, textInput } from '../../ui/kit/index.js';
import { buildForm } from '../../ui/kit/form.js';
import { toast, toastError } from '../../ui/kit/toast.js';
import { confirmDlg } from '../../ui/kit/dialog.js';
import { canEdit } from './common.js';
import { pickSourceKey } from './book-shared.js';
import { orderNameButton } from './book-name.js';

const hhmm = () => new Date().toTimeString().slice(0, 5);

export function mountBookFieldEditor({ S, edits: readEdits, actionBusy, position, slot, sideEmpty, lock, setStat, refreshRow, refreshFocus, render, warnOpenEdit }) {
  return function openEditorNow(idx, initial, nameEdit) {
    if (S.cur) { if (S.cur.busy()) return; if (S.cur.dirty()) { warnOpenEdit(); return; } S.cur.cancel(); }
    const entry = readEdits()[idx];
    // Команда исправления имени открывает поле после загрузки экземпляра, пока сама ещё выполняется.
    if (!entry || (actionBusy() && entry.spec.fieldKey !== 'name')) return;
    const { view, spec } = entry;
    // Перерисовка сохраняет ту версию паспорта, которую открыл менеджер.
    if (spec.fieldKey === 'name') { nameEdit ??= {}; nameEdit.save ??= spec.save; }
    const measurement = !!spec.measurement;
    if (measurement) { nameEdit ??= {}; nameEdit.save ??= spec.save; }
    const finish = (next) => {
      S.cur = null;
      if (next && readEdits()[idx + next]) { render(idx + next); return; }
      render();
      if (measurement) readEdits().find(({ spec: entry }) => entry.measurement === spec.measurement)?.view.focus({ preventScroll: true });
    };
    const isTa = !measurement && !spec.options;
    const inputs = spec.pair ? sectionInputs(initial ?? spec.text) : null;
    const ctl = inputs?.control || (measurement ? textInput({ label: spec.label, value: initial ?? spec.text, inputmode: 'decimal', max: 30 }).input : isTa
      ? buildForm([{ key: 'text', label: spec.label, type: 'textarea', rows: spec.rows || 2, wide: true, max: 50000 }], { text: initial ?? spec.text }).el.querySelector('textarea')
      : select({ label: spec.label, value: spec.text, options: spec.options }));
    if (isTa) ctl.classList.add('bk-ta');
    if (measurement && !inputs) ctl.classList.add('bk-measurement-input');
    const fit = () => { if (isTa) ctl.rows = Math.min(30, Math.max(spec.rows || 2, ctl.value.split('\n').length + (ctl.value.length > 60 ? 1 : 0))); };
    const st = h('span', { class: 'bk-st', 'aria-live': 'polite' }, nameEdit?.feedback);
    if (measurement) nameEdit.initial ??= spec.text;
    const dirty = () => ctl.value !== (measurement ? nameEdit.initial : spec.text);
    let working = false;
    const srcState = {};
    const saveLocal = async (next) => {
      if (working) return;
      if (!dirty()) { finish(next); return; }
      busy(true); st.textContent = 'Сохраняю…'; setStat('Сохраняю…', 'busy');
      try { await lock(() => nameEdit ? nameEdit.save(ctl.value, nameEdit.nameSource) : spec.save(ctl.value)); }
      catch (e) {
        busy(false);
        st.textContent = 'Не сохранено: ' + (e?.message || 'Не удалось сохранить. Повторите нажатие.');
        if (measurement) { nameEdit.feedback = st.textContent; ctl.focus(); }
        setStat('Не сохранено — причина под полем', 'err'); toastError(e); return;
      }
      if (!measurement) S.cur = null;
      setStat('Сохранено в ' + hhmm(), 'ok');
      try { await refreshRow(); } catch { toast('Сохранено. Откройте паспорт заново, чтобы увидеть обновление.', { error: true }); }
      S.changed = true;
      refreshFocus();
      finish(next);
    };
    const saveShared = async () => {
      if (working) return;
      busy(true); st.textContent = 'Проверяю справочник…';
      try {
        const pick = await pickSourceKey(spec.shared, box, srcState);
        if (pick.stop) { busy(false); st.textContent = pick.stop; return; }
        const t = await lock(() => spec.shared.target(ctl.value, pick.key));
        const text = 'Источник: ' + t.target + '. Затронет изделий: ' + t.affected + '. Новые сборки паспортов получат этот текст; этот и выданные паспорта не изменятся.';
        if (!(await confirmDlg('Сохранить в справочнике?', text, { okText: 'Сохранить в справочнике' }))) { busy(false); st.textContent = ''; return; }
        await lock(() => spec.shared.promote(ctl.value, t.token, pick.key));
        toast('Сохранено: ' + t.target + '. Текст этого паспорта не изменён.');
        setStat('В справочник сохранено в ' + hhmm(), 'ok');
        busy(false); S.cur = null; render();
      } catch (e) { busy(false); st.textContent = ''; toastError(e); }
    };
    const local = button({ label: spec.saveLabel || 'Сохранить в этом паспорте', kind: 'primary', size: 'S', title: 'Enter или Ctrl+Enter', onClick: () => saveLocal() });
    const fromOrder = spec.fieldKey === 'name' && nameEdit ? orderNameButton(position, spec.text, ctl, nameEdit, (title) => { ctl.value = title; fit(); ctl.focus(); }) : null;
    const shared = spec.shared && canEdit() ? button({ label: 'В справочник', size: 'S', title: 'Для всех изделий этой категории или источника', onClick: saveShared }) : null;
    const reset = spec.original != null && spec.original !== '' ? button({ label: 'Вернуть исходный', kind: 'ghost', size: 'S', title: 'Подставить текст из справочника, как было до правки', onClick: () => { ctl.value = spec.original; fit(); ctl.focus(); } }) : null;
    const removeBtn = spec.remove ? button({ label: 'Удалить строку', kind: 'ghost', size: 'S', title: 'Убрать эту строку из таблицы обслуживания', onClick: async () => {
      if (working) return;
      if (!(await confirmDlg('Удалить строку?', 'Строка исчезнет только из этого паспорта.', { okText: 'Удалить', danger: true }))) return;
      busy(true); st.textContent = 'Удаляю…'; setStat('Удаляю…', 'busy');
      try { await lock(() => spec.remove()); }
      catch (e) { busy(false); st.textContent = 'Не удалено'; setStat('Не удалено', 'err'); toastError(e); return; }
      S.cur = null;
      setStat('Удалено в ' + hhmm(), 'ok');
      try { await refreshRow(); } catch { toast('Строка удалена. Откройте паспорт заново, чтобы увидеть обновление.', { error: true }); }
      S.changed = true;
      refreshFocus();
      render();
    } }) : null;
    const cancelBtn = button({ label: 'Отмена', cls: measurement ? 'bk-measurement-cancel' : undefined, kind: 'ghost', size: 'S', title: 'Esc', onClick: () => { if (!working) finish(); } });
    const busy = (on) => { working = on; [local, fromOrder, shared, reset, removeBtn, cancelBtn].forEach((b) => b && (b.disabled = on)); ctl.disabled = on; };
    const box = h('div', { class: measurement ? 'bk-ed bk-ed-inline bk-measurement-edit' : 'bk-ed bk-ed-inline' },
      h('div', { class: 'bk-ed-label' }, spec.scope || spec.label || 'Правка'),
      inputs?.element || ctl,
      inputs ? h('p', { class: 'hint' }, 'Оставьте оба поля пустыми, чтобы убрать подпись.') : null,
      h('div', { class: 'bk-ed-row' }, local, fromOrder, shared, reset, removeBtn, cancelBtn),
      h('div', { class: 'bk-ed-row' }, st, measurement ? null : h('span', { class: 'bk-keys' }, 'Enter — сохранить · Esc — отмена · Tab — дальше')));
    if (isTa) ctl.addEventListener('input', fit);
    for (const input of inputs?.fields || [ctl]) input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); if (!working) finish(); }
      else if (e.key === 'Enter' && (isTa ? !e.shiftKey || e.ctrlKey || e.metaKey : true)) { e.preventDefault(); saveLocal(); }
      else if (!measurement && e.key === 'Tab') { e.preventDefault(); saveLocal(e.shiftKey ? -1 : 1); }
    });
    // C141: правка на листе — не уводим в правую колонку
    if (measurement) { view.removeAttribute('role'); view.removeAttribute('aria-label'); view.removeAttribute('tabindex'); }
    view.classList.add('is-editing');
    view.replaceChildren(box);
    slot.replaceChildren(sideEmpty());
    fit();
    S.cur = { idx, dirty, nameEdit, busy: () => working, value: () => ctl.value, cancel: () => { if (!working) finish(); }, focus: () => ctl.focus(), warn: (text) => { st.textContent = text; } };
    ctl.focus();
    view.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
}

function sectionInputs(raw) {
  const [length, width] = JSON.parse(raw);
  const field = (label, value) => textInput({ label, value, inputmode: 'decimal', max: 30, cls: 'bk-measurement-part' });
  const a = field('Д — длина, мм', length), b = field('Ш — ширина, мм', width);
  const fields = [a.input, b.input];
  const control = {
    get value() { return JSON.stringify(fields.map((input) => input.value)); },
    set disabled(value) { fields.forEach((input) => { input.disabled = value; }); },
    focus() { fields[0].focus(); },
  };
  return { control, fields, element: h('div', { class: 'bk-section-inputs' }, a.el, b.el) };
}
