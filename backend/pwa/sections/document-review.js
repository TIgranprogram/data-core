import { api, PREFIX, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { date, dateTime } from '../core/format.js';
import { viewAsActive } from '../core/view-as.js';
import { newKey } from '../core/write-retry.js';
import { mountBoard } from '../ui/kit/board.js';
import { button, field, fieldRow, link, modal, section, select, textInput, toast } from '../ui/kit/index.js';

const endpoint = '/supply/document-review';
const reasons = {
  identify: ['Опознать документ', 'Сверяет менеджер снабжения.'],
  duplicate: ['Проверить совпадение', 'Сверяет менеджер снабжения.'],
  payment: ['Подтвердить оплату', 'Сверяет бухгалтер.'],
  receipt: ['Подтвердить получение', 'Сверяет кладовщик или ответственный за прямую поставку.'],
  allocation: ['Указать объект и статью', 'Сверяет ответственный за заказ.'],
  conflict: ['Уточнить расхождение', 'Сверяет менеджер снабжения с ответственным за документ.'],
  reviewed: ['Разобрано', 'Решение по проверке сохранено.'],
};
const kinds = { invoice: 'Счёт', contract: 'Договор', other: 'Другой документ', unknown: 'Документ' };
const sources = { max: 'MAX', pult: 'Пульт' };
const maxGroups = { sportstroyug: 'СПОРТСТРОЙЮГ', 'sportin-yug': 'СПОРТИН-ЮГ' };
const groupNames = row => (row.sourceGroups || []).map(group => maxGroups[group]).filter(Boolean).join(', ');
function title(row) {
  const label = kinds[row.kind] || 'Документ';
  const ref = row.number ? ' № ' + row.number : ' · карточка ' + row.id.slice(-8);
  return label + ref + (row.date ? ' от ' + date(row.date) : '');
}
const options = Object.entries(reasons).map(([key, [label]]) => [key, label]);

function showCase(row) {
  const port = Number(localStorage.getItem('dc-review-pult-port'));
  const originalUrl = new URL('http://127.0.0.1:' + (Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 47811));
  originalUrl.hash = 'document-intake?' + new URLSearchParams({ reviewCase: row.id, target: location.origin + PREFIX + '/api' });
  const original = link({ href: originalUrl.href, target: '_blank', label: 'Найти оригинал в моём Пульте' });
  original.rel = 'noopener noreferrer';
  const list = h('ol'), status = h('p', { role: 'status' });
  let next = 1;
  const more = button({ label: 'История решений', onClick: async () => {
    more.disabled = true;
    status.textContent = 'Загрузка истории…';
    try {
      const data = await api(endpoint + '/cases/' + encodeURIComponent(row.id) + '/history', { query: { page: next, limit: 20 } });
      for (const event of data.items) {
        list.append(h('li', null, h('b', null, reasons[event.previousReason][0] + ' → ' + reasons[event.reason][0]),
          h('div', null, event.note), h('small', null, dateTime(event.changedAt), ' · ', event.by)));
      }
      next++;
      status.textContent = data.total ? 'Показано решений: ' + list.children.length + ' из ' + data.total : 'Решений пока нет.';
      more.hidden = list.children.length >= data.total;
      more.textContent = 'Ещё решения';
    } catch {
      status.textContent = 'Не удалось загрузить историю решений.';
      more.textContent = 'Повторить загрузку истории';
    } finally { more.disabled = false; }
  } });
  return modal({ title: title(row), okText: 'Закрыть', cancelText: '',
    body: h('div', null, h('p', null, reasons[row.reason][0]), h('p', null, reasons[row.reason][1]),
      h('p', null, 'Источник: ', sources[row.source]), groupNames(row) ? h('p', null, 'Группа MAX: ', groupNames(row)) : null, row.supplier ? h('p', null, 'Поставщик: ', row.supplier) : null,
      row.order ? h('p', null, 'Заказ / объект: ', row.order) : null,
      row.note ? h('p', null, 'Последнее решение: ', row.note) : null,
      h('p', null, original), more, status, list) });
}

/** Счёт остаётся в существующем учёте; эта команда меняет задачу проверки. */
export function mountDocumentReview() {
  const source = select({ label: 'Источник', options: [['', 'Все источники'], ...Object.entries(sources)] });
  const group = select({ label: 'Группа MAX', options: [['', 'Все группы'], ...Object.entries(maxGroups)] });
  const supplier = textInput({ label: 'Поставщик', max: 200, onEnter: () => draw() });
  const order = textInput({ label: 'Заказ / объект', max: 200, onEnter: () => draw() });
  const reason = select({ label: 'Колонка', options: [['', 'Все колонки'], ...options] });
  const host = h('div');
  let board, generation = 0, retry = null;

  async function routeRows(rows) {
    const current = generation;
    const selected = rows.map(row => ({ id: row.id, revision: row.revision })).sort((a, b) => a.id.localeCompare(b.id));
    const key = JSON.stringify(selected);
    const last = retry?.key === key ? retry.body : null;
    const targets = options.filter(([value]) => rows.some(row => row.reason !== value));
    const destination = select({ label: 'Куда перенести', options: [['', 'Выберите колонку'], ...targets], value: last?.reason || '', onChange: preview });
    const note = textInput({ label: 'Почему переносите документы?', max: 500, required: true, value: last?.note || '' });
    const summary = h('p', { role: 'status' });
    const from = new Map(rows.map(row => [row.id, row.reason]));
    function moving() { return selected.filter(item => from.get(item.id) !== destination.value); }
    function preview() {
      summary.textContent = destination.value ? 'К переносу: ' + moving().length + ' из ' + rows.length + '. ' + reasons[destination.value][1] : 'Выбрано документов: ' + rows.length;
    }
    preview();
    const body = await modal({ title: 'Перенести документы в колонку', okText: 'Подтвердить перенос',
      body: h('div', null, field('Куда перенести', destination), summary,
        note.el, section({ title: 'Выбранные документы', count: rows.length, plain: true,
          body: h('ul', null, rows.map(row => h('li', null, title(row), row.supplier ? ' · ' + row.supplier : ''))) }),
        h('p', { class: 'hint' }, 'Платежи и складские остатки останутся прежними.')),
      onOk: () => {
        if (!destination.value || !note.value.trim()) throw Error('Выберите колонку и напишите, почему переносите документы.');
        const items = moving();
        if (!items.length || items.length > 100) throw Error('За один перенос можно выбрать от 1 до 100 документов.');
        const reason = destination.value, text = note.value.trim();
        if (last && last.reason === reason && last.note === text) return last;
        return { requestId: newKey(), items, reason, note: text };
      } });
    if (!body || current !== generation) return;
    retry = { key, body };
    try {
      const result = await api(endpoint + '/route', { method: 'POST', body });
      if (current !== generation) return;
      const confirmed = new Map(result?.items?.map(row => [row.id, row]));
      if (result?.requestId !== body.requestId || confirmed.size !== body.items.length ||
        !body.items.every(item => confirmed.get(item.id)?.revision === item.revision + 1 && confirmed.get(item.id)?.reason === body.reason)) {
        throw Error('Сервер не подтвердил перенос всех документов. Повторите прежнее действие для проверки.');
      }
      retry = null;
      toast('Документы перенесены: ' + body.items.length);
      return { succeededIds: selected.map(item => item.id) };
    } catch (error) {
      if (current !== generation) return;
      if (error.status === 409) {
        toast('Документы изменились. Список обновлён, проверьте выбор заново.', { error: true });
        draw();
        return;
      }
      throw error;
    }
  }

  function draw() {
    generation++; retry = null; board?.destroy();
    const multi = { always: true, actions: [{ label: 'Перенести в колонку', run: routeRows }] };
    const columns = options.filter(([key]) => !reason.value || reason.value === key)
      .map(([key, label]) => ({ key, label, hint: reasons[key][1], query: { reason: key }, portion: true, tone: key === 'reviewed' ? 'ok' : 'dim',
        multi: viewAsActive(session.realUser) ? undefined : multi }));
    const query = {};
    if (source.value) query.source = source.value;
    if (group.value) query.sourceGroup = group.value;
    if (supplier.input.value.trim()) query.supplier = supplier.input.value.trim();
    if (order.input.value.trim()) query.order = order.input.value.trim();
    board = mountBoard({ columns, selectionLabel: 'Выбранные документы', pickLabel: row => 'Выбрать документ: ' + title(row),
      card: row => ({ title: title(row), meta: [row.supplier, row.order, groupNames(row)].filter(Boolean).join(' · '), side: sources[row.source] }) },
      endpoint + '/cases', query, { onOpen: showCase });
    host.replaceChildren(board.el);
  }
  const filters = fieldRow(
    field('Источник', source), field('Группа MAX', group), supplier.el, order.el, field('Колонка', reason),
    button({ label: 'Применить', onClick: draw }));
  const el = h('div', null, h('div', { class: 'page-head' }, h('h1', null, 'Разбор документов')), filters, host);
  draw();
  return { el, reload: () => board.reload(), destroy: () => { generation++; board.destroy(); } };
}
