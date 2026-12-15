import { api, session } from '../core/api.js';
import { patch } from '../core/router.js';
import { h } from '../core/dom.js';
import { button, field, select, textInput } from '../ui/kit/index.js';

const labels = { payment: 'Отметить оплату', stock: 'Оформить поступление на склад', direct: 'Получено напрямую', cancel: 'Отменить' };
export const actionButton = (label, onClick) => button({ label, onClick, size: 'S' });
const post = (name, body) => api('/supply/imports/' + name, { method: 'POST', noWait: true, body });
export const amountText = (value, currency) => value == null ? '—' :
  Number(value).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + (currency === 'RUB' ? '₽' : currency || '');
const paragraph = (...parts) => h('div', { class: 'im-row' }, parts.map(x => typeof x === 'string' ? h('span', null, x) : x));
const option = (value, label) => [value, label];

function numberField(label, max, step) {
  return Object.assign(textInput({ type: 'number', label, placeholder: '0' }).input, { min: 0, step, max });
}

// Только снимок выбора в памяти этого сеанса. В адрес не передаются документы и суммы.
let pendingJob;
export function importActions(snapshot, { onBegin, onComplete }) {
  return paragraph(...Object.entries(labels).filter(([k]) => k !== 'payment' || session.canMoney)
    .map(([action, label]) => actionButton(label, () => {
      onBegin();
      pendingJob = { action, snapshot, onComplete, sessionId: session.user?.id };
      patch({ of: 'importaction', new: '1', open: null });
    })));
}

function build() {
  const job = pendingJob;
  pendingJob = null;
  if (!job || !session.canEdit || !session.canMoney || job.sessionId !== session.user?.id) {
    throw new Error('Выберите счета заново в реестре импорта.');
  }
  const { snapshot, action, sessionId, onComplete } = job;
  const stage = h('div', { class: 'import-view' });
  const error = h('div', { role: 'alert' });
  const title = h('strong');
  let busy = false, modified = false;
  stage.addEventListener('input', () => { modified = true; });
  function valid() { return stage.isConnected && session.user?.id === sessionId; }
  async function begin() {
    title.textContent = labels[action] + ' · ' + snapshot.length;
    stage.replaceChildren(title, 'Проверяем выбранные документы…');
    try {
      const records = [];
      for (let i = 0; i < snapshot.length; i += 30) {
        const part = snapshot.slice(i, i + 30);
        const data = await post('selection', { items: part });
        if (!valid()) return;
        for (const { id, version } of part) {
          const r = data.items.find(x => x.id === id);
          if (!r || r.version !== version) throw new Error('Список изменился. Обновите выбор.');
          records.push(r);
        }
      }
      const fields = h('div', { class: 'im-grid' });
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(new Date());
      const day = Object.assign(textInput({ type: 'date', label: 'Дата операции' }).input, { required: true, max: today,
        ...(['stock', 'direct'].includes(action) ? { min: today, value: today } : {}) });
      const text = Object.assign(textInput({ max: 1000 }).input, { required: true });
      text.removeAttribute('aria-label');
      const body = { action };
      if (action !== 'cancel') fields.append(field('Дата операции', day));
      if (action !== 'stock') fields.append(field({ payment: 'Основание платежа', direct: 'Объект или назначение', cancel: 'Причина отмены' }[action], text));
      let target;
      if (action === 'stock') {
        const stock = await api('/stock/warehouses');
        target = select({ label: 'Склад', options: [option('', 'Выберите склад'),
          ...stock.items.filter(x => x.id === stock.defaultId).map(x => option(x.id, x.name))] });
        target.required = true;
        fields.append(field('Склад', target));
      } else if (action === 'direct') {
        target = select({ label: 'Куда получено', options: [option('', 'Выберите назначение'),
          option('office', 'Офис'), option('workshop', 'Цех'), option('smr', 'СМР')] });
        target.required = true;
        fields.append(field('Куда получено', target));
      }
      const edits = records.map(r => {
        const line = h('div', { class: 'im-stage' }, paragraph(h('b', null, '№ ' + (r.number || 'без номера')),
          r.supplierName, r.companyName, r.reason));
        const values = [];
        if (r.reason) return { line, read: () => ({ id: r.id, version: r.version }) };
        if (action === 'payment') {
          const amount = numberField('Сумма оплаты № ' + r.number, r.balance, 0.01);
          line.append(paragraph('Остаток', amountText(r.balance, r.currency), amount));
          values.push(amount);
        } else if (action !== 'cancel') {
          for (const x of r.lines || []) {
            const left = Math.max(0, x.quantity - (x.receivedQty || 0));
            if (!left) continue;
            const qty = numberField(x.title, left, 0.001);
            values.push({ id: x.id, qty });
            line.append(paragraph(x.title, 'Осталось ' + left + ' ' + (x.unit || ''), qty));
          }
        }
        return { line, read: () => ({ id: r.id, version: r.version,
          ...(action === 'payment' ? { amount: Number(values[0].value) }
            : action === 'cancel' ? {} : { lines: values.filter(v => Number(v.qty.value) > 0).map(v => ({ id: v.id, quantity: Number(v.qty.value) })) }) }) };
      });
      const form = h('form', { class: 'im-stage' }, fields, edits.map(e => e.line));
      const edit = () => {
        error.textContent = '';
        stage.replaceChildren(title, form, error, paragraph(preview));
      };
      const back = actionButton('Назад', edit);
      const preview = actionButton('Проверить список', async () => {
        if (busy) return;
        if (!form.reportValidity()) return;
        error.textContent = '';
        if (action !== 'cancel') body.date = day.value;
        if (action === 'payment') body.basis = text.value.trim();
        if (action === 'direct') { body.destination = text.value.trim(); body.directCostCenter = target.value; }
        if (action === 'stock') body.warehouseId = target.value;
        if (action === 'cancel') body.reason = text.value.trim();
        body.items = edits.map(e => Object.fromEntries(Object.entries(e.read()).filter(([k,v]) => k === 'lines' ? v.length : k !== 'amount' || v > 0)));
        busy = true;
        form.inert = true;
        back.disabled = true;
        try {
          const review = await post('preview', body);
          if (!valid()) return;
          const included = review.items.filter(x => !x.reason).length;
          const confirm = button({ label: 'Подтвердить', kind: 'primary', onClick: async () => {
            if (busy) return;
            busy = true;
            error.textContent = '';
            back.disabled = true;
            try {
              const result = await post('confirm', { token: review.token });
              if (!valid()) return;
              modified = false;
              onComplete();
              stage.replaceChildren(title, ...result.items.map(x => paragraph(
                byId.get(x.id)?.number ? '№ ' + byId.get(x.id).number : 'Счёт недоступен', x.ok ? 'Выполнено' : x.reason || 'Не выполнено')));
            } catch (e) {
              error.textContent = 'Проверьте результат перед новой операцией. ' + e.message;
              confirm.textContent = 'Проверить повторно с тем же ключом';
            } finally { busy = false; }
          } });
          const byId = new Map(records.map(record => [record.id, record]));
          const selected = target?.selectedOptions[0]?.textContent;
          stage.replaceChildren(title, h('b', null, 'К выполнению ' + included + ' из ' + review.items.length), paragraph(body.date, text.value, selected), review.consequences,
            ...review.items.map(x => {
              const record = byId.get(x.id);
              const lines = (x.lines || []).map(item => {
                const line = record?.lines?.find(candidate => candidate.id === item.id);
                return paragraph(line?.title, String(item.quantity), line?.unit);
              });
              return h('div', { class: 'im-stage' }, paragraph(x.number ? '№ ' + x.number : 'Счёт недоступен',
                x.companyName, record?.supplierName, amountText(x.amount, x.currency), x.reason && h('strong', null, 'Исключён · ' + x.reason)), lines);
            }),
            h('b', null, action === 'payment' ? 'К учёту по компаниям' : 'Суммы включённых счетов по компаниям'),
            ...review.totals.map(t => paragraph(h('b', null, t.companyName), amountText(t.amount, t.currency))),
            error, paragraph(back, review.token && review.items.some(x => !x.reason) ? confirm : null));
        } catch (e) { error.textContent = e.message; }
        finally { busy = false; form.inert = false; back.disabled = false; }
      });
      form.onsubmit = e => e.preventDefault();
      edit();
    } catch (e) { stage.replaceChildren(title, e.message); }
  }
  begin();
  return { el: stage, readonly: true, dirty: () => modified, busy: () => busy };
}

export const importActionCard = {
  id: 'importaction', title: 'Импортированные счета', newTitle: 'Импортированные счета', popout: false,
  get: async () => ({}), card: { heading: () => 'Импортированные счета' }, form: { build },
};
