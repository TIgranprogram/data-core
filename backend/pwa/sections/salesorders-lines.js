import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { money, newUid, qty } from '../core/format.js';
import { actions, buildForm, button, errText, section, toast } from '../ui/kit/index.js';
import { busyBlock, failBlock } from '../ui/kit/busy.js';
import { positionsTable } from '../ui/kit/screens/blocks.js';
import { posPic } from '../ui/kit/pos-pic.js';
import { ourLine, seq } from './order-blocks.js';
import { distributionRow } from './order-lines.js';
import { orders } from './orders.js';
import { parseContractLines } from './salesorders-import.js';

function pasteLines(orderId, { onVisibility, refreshLines, finish }) {
  let entries = [];
  let batch = null;
  let busy = false;
  const fields = buildForm([{ key: 'lines', label: 'Строки из Excel', type: 'textarea', rows: 5, wide: true }]);
  const editor = fields.el.querySelector('textarea');
  editor.removeAttribute('maxlength');
  const rows = h('div');
  const status = h('p', { class: 'hint', role: 'status', hidden: true });
  const open = button({ label: 'Вставить списком…', size: 'S', onClick: () => { form.hidden = false; onVisibility(true); editor.focus(); } });
  const close = button({ label: 'Закрыть вставку', kind: 'ghost', onClick: () => reset() });
  const preview = button({ label: 'Проверить строки', onClick: () => {
    entries = parseContractLines(editor.value, session.canMoney).map(row => ({ ...row, selected: !row.error }));
    showRows();
  } });
  const add = button({ label: 'Добавить', kind: 'primary', onClick: () => send() });
  add.hidden = true;
  const instructions = h('p', { class: 'hint' }, `Вставьте колонки №, наименование, ед. изм. и количество${session.canMoney ? ', затем цену при наличии' : ''}. Договор присвоит новые номера.`);
  const form = h('div', { hidden: true, onkeydown: (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault(); event.stopPropagation();
    if (!busy) reset();
  } },
  fields.el, instructions,
  actions(preview, close), rows, status, actions(add));
  const available = () => entries.some(row => row.selected && !row.saved);
  editor.addEventListener('input', () => { entries = []; rows.replaceChildren(); status.hidden = true; add.hidden = true; });

  function showRows() {
    const visible = batch ? batch.map(({ row }) => row) : entries;
    add.hidden = !entries.length;
    add.disabled = busy || !available();
    add.textContent = busy ? 'Добавляю…' : batch ? 'Повторить добавление' : 'Добавить';
    status.hidden = !!entries.length;
    status.textContent = 'Вставьте хотя бы одну строку';
    rows.replaceChildren(entries.length ? positionsTable({
      label: 'Позиции из Excel',
      columns: [{ label: '№ из файла' }, { label: 'Наименование' }, { label: 'Кол-во', num: true },
        ...(session.canMoney ? [{ label: 'Цена, ₽', num: true }] : [])],
      pick: batch ? undefined : {
        isOn: ({ entry }) => entry.selected,
        set: ({ entry }, selected) => { entry.selected = selected; add.disabled = !available(); },
      },
      groups: [{ rows: visible.map(row => ({ key: row.error ? undefined : row.rowNo, entry: row, cells: [
        row.number,
        h('div', null, row.title, row.error || row.failure ? h('div', { class: 'neg small' }, row.error || row.failure) : row.saved ? h('div', { class: 'muted small' }, 'Добавлено') : null),
        row.line ? `${qty(row.line.qty)} ${row.line.unit}` : row.unit,
        ...(session.canMoney ? [row.line?.unitPrice == null ? '' : money(row.line.unitPrice)] : []),
      ] })) }],
    }) : null);
  }

  function reset() {
    form.hidden = true;
    editor.value = '';
    fields.el.hidden = false;
    instructions.hidden = false;
    preview.hidden = false;
    entries = [];
    batch = null;
    rows.replaceChildren();
    status.hidden = true;
    add.hidden = true;
    onVisibility(false);
    open.focus();
  }

  async function send() {
    if (busy || !available()) return;
    batch ??= entries.filter(row => row.selected).map(row => ({ row, clientUid: newUid() }));
    busy = true;
    preview.hidden = true;
    close.disabled = true;
    fields.el.hidden = true;
    instructions.hidden = true;
    showRows();
    for (const { row, clientUid } of batch) {
      if (row.saved) continue;
      row.failure = '';
      try {
        const { title, unit, qty, unitPrice } = row.line;
        const saved = await orders.form.create({ orderId, title, unit, qty, clientUid, ...(session.canMoney && unitPrice !== undefined ? { unitPrice } : {}) });
        if (!saved?.id) throw new Error('Добавление этой позиции ещё не подтверждено');
        row.saved = true;
      } catch (error) {
        row.failure = errText(error);
        break;
      }
    }
    busy = false;
    close.disabled = false;
    const savedCount = batch.filter(({ row }) => row.saved).length;
    if (savedCount < batch.length) {
      showRows();
      status.hidden = false;
      status.textContent = `Добавлено ${savedCount} из ${batch.length}. Повтор продолжит с оставшихся строк.`;
      if (savedCount) refreshLines();
      return;
    }
    reset();
    toast(`Добавлено позиций: ${savedCount}`);
    finish();
  }
  return { open, form };
}

/** Блок «Позиции» в окне договора и действия для добавления строк. */
export function contractLinesBlock(r, { canAdd, addLineBtn, openLine, onAdded }) {
  const editable = canAdd(r);
  const body = h('div', null, busyBlock('позиции договора', { cls: 'so-state' }));
  const paste = editable ? pasteLines(r.id, {
    onVisibility: open => { controls.hidden = open; }, refreshLines: () => load(), finish: onAdded,
  }) : null;
  const controls = paste ? actions(addLineBtn(r), paste.open) : null;
  const paint = (lines) => {
    const live = lines.filter((l) => !l.cancelledAt);
    const hasPic = (l) => !!(l.photo && (l.photo.url || l.photo.thumb));
    const rows = live.map((l, i) => ({ onOpen: openLine(l), cells: [{ v: seq(l, i), cls: 'muted' }, posPic(hasPic(l) ? l.photo : null, hasPic(l) ? 'lg' : 'sm'),
      h('div', null, l.title, ourLine(l), l.color || l.notes ? h('div', { class: 'muted small' }, [l.color && 'Цвет: ' + l.color, l.notes].filter(Boolean).join(' · ')) : null,
        distributionRow(l, editable && !l.cancelledAt, onAdded)),
      { v: `${qty(l.qty)} ${l.unit || ''}`, cls: 'num nowrap' }] }));
    body.replaceChildren(
      positionsTable({ columns: [{ label: '№' }, { label: '', phoneHide: true }, { label: 'Название', wrap: true }, { label: 'Кол-во', num: true }], groups: [{ rows }], label: 'Позиции договора', empty: { title: 'В договоре позиций пока нет.', hint: editable ? 'Нажмите «+ Позиция» — поля откроются справа.' : '' } }),
      controls);
  };
  const load = () => api(`/production-orders/${encodeURIComponent(r.productionNo || r.id)}`)
    .then((d) => paint(((d.orders || []).find((o) => String(o.id) === String(r.id)) || {}).lines || []))
    .catch((e) => body.replaceChildren(failBlock(e, load, { cls: 'so-state', text: 'Позиции договора не загрузились' })));
  load();
  return section({ title: 'Позиции', tone: 'main', open: true, body: [body, paste?.form] });
}
