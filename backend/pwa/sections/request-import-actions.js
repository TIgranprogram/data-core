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
  const foot = h('div', { class: 'im-action-bar' });
  const hint = h('span', { role: 'status' });
  const receipt = action === 'stock' || action === 'direct';
  const saveLabel = receipt ? 'Сохранить приёмку' : action === 'payment' ? 'Сохранить оплату' : 'Подтвердить отмену';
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
      // Введённое вручную количество, в том числе ноль, всегда имеет приоритет.
      const quantities = [];
      const amounts = [];
      function fillEmpty(rows) {
        for (const input of rows) {
          if (!input.value && !input.validity.badInput) input.value = input.max;
        }
        modified = true;
        updateHint();
      }
      const edits = records.map(r => {
        const line = h('div', { class: 'im-stage' }, paragraph(h('b', null, '№ ' + (r.number || 'без номера')),
          r.supplierName, r.companyName, r.reason));
        const values = [];
        if (r.reason) return { line, read: () => ({ id: r.id, version: r.version }) };
        if (action === 'payment') {
          if ((r.balance != null && r.balance <= 0) || r.status === 'paid') {
            line.append('Счёт уже оплачен');
            return { line, read: () => ({ id: r.id, version: r.version }) };
          }
          const amount = numberField('Сумма оплаты № ' + r.number, r.balance, 0.01);
          line.append(paragraph('Остаток', amountText(r.balance, r.currency), amount));
          values.push(amount);
          amounts.push(amount);
        } else if (action !== 'cancel') {
          for (const x of r.lines || []) {
            const left = Number((x.quantity - (x.receivedQty || 0)).toPrecision(15));
            if (!(left > 0) || x.status === 'received') continue;
            const unavailable = x.status === 'cancelled' ? 'Позиция отменена'
              : x.kind && x.kind !== 'goods' && action === 'stock' ? 'На склад можно принять только товар'
                : !x.materialId ? 'Сначала сверьте номенклатуру'
                  : action === 'direct' && x.receivedQty ? 'Уже принята часть. Проверьте остаток в счёте' : '';
            if (unavailable) { line.append(paragraph(x.title, unavailable)); continue; }
            const qty = numberField(x.title, left, 0.001);
            quantities.push(qty);
            values.push({ id: x.id, qty });
            line.append(paragraph(x.title, 'Осталось ' + left + ' ' + (x.unit || ''), field('Получено', qty)));
          }
          if (values.length) {
            line.firstElementChild.append(actionButton('Заполнить остаток', () => fillEmpty(values.map(v => v.qty))));
          } else if (line.childElementCount === 1) line.append('Все позиции уже приняты');
        }
        return { line, read: () => ({ id: r.id, version: r.version,
          ...(action === 'payment' ? { amount: Number(values[0].value) }
            : action === 'cancel' ? {} : { lines: values.filter(v => Number(v.qty.value) > 0).map(v => ({ id: v.id, quantity: Number(v.qty.value) })) }) }) };
      });
      const inputs = receipt ? quantities : amounts;
      const instructions = receipt
        ? (action === 'direct' ? 'Укажите полное количество только для полученных напрямую позиций.'
          : 'Введите фактически полученное количество. Для частичной приёмки укажите только доставленную часть.')
        : action === 'payment' ? 'Введите фактически оплаченную сумму по каждому счёту.' : '';
      const form = h('form', { class: 'im-stage' }, fields,
        instructions && paragraph(instructions, 'Пустые поля пропускаются. Сохранение после проверки.'),
        receipt && quantities.length > 1 ? paragraph(actionButton('Заполнить все остатки', () => fillEmpty(quantities)),
          'Заполнятся только пустые поля. Проверьте количество перед сохранением.') : null, edits.map(e => e.line));
      const updateHint = () => {
        const filled = inputs.filter(input => Number(input.value) > 0).length;
        hint.textContent = action === 'cancel' ? 'Сначала проверьте список'
          : !inputs.length ? (receipt ? 'Нет доступных позиций для приёмки' : 'Нет счетов для оплаты')
            : !filled ? (receipt ? 'Укажите полученное количество' : 'Укажите сумму оплаты')
              : (receipt ? 'Позиций к приёмке ' : 'Сумм к оплате ') + filled + ' из ' + inputs.length;
        preview.disabled = action !== 'cancel' && !filled;
      };
      form.addEventListener('input', updateHint);
      const top = () => title.scrollIntoView({ block: 'start' });
      const edit = () => {
        error.textContent = '';
        stage.replaceChildren(title, form);
        foot.replaceChildren(hint, error, preview);
        updateHint();
        top();
      };
      const back = actionButton('Назад', edit);
      const preview = button({ label: 'Проверить список', kind: 'primary', onClick: async () => {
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
        preview.disabled = true;
        back.disabled = true;
        try {
          const review = await post('preview', body);
          if (!valid()) return;
          const included = review.items.filter(x => !x.reason).length;
          const allowed = !!review.token && included > 0;
          const confirm = button({ label: saveLabel, kind: 'primary', onClick: async () => {
            if (busy || !allowed) return;
            busy = true;
            confirm.disabled = true;
            error.textContent = '';
            back.disabled = true;
            try {
              const result = await post('confirm', { token: review.token });
              if (!valid()) return;
              modified = false;
              foot.replaceChildren();
              onComplete();
              stage.replaceChildren(title, ...result.items.map(x => paragraph(
                byId.get(x.id)?.number ? '№ ' + byId.get(x.id).number : 'Счёт недоступен', x.ok ? 'Выполнено' : x.reason || 'Не выполнено')));
              top();
            } catch (e) {
              hint.textContent = 'Сохранение не подтверждено';
              error.textContent = e.message + ' Повтор продолжит ту же операцию. Проведённые позиции повторно не учитываются.';
              confirm.textContent = 'Повторить сохранение';
            } finally { busy = false; confirm.disabled = !allowed; }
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
            review.totals.length ? h('b', null, action === 'payment' ? 'К учёту по компаниям' : 'Суммы включённых счетов по компаниям') : null,
            ...review.totals.map(t => paragraph(h('b', null, t.companyName), amountText(t.amount, t.currency))));
          confirm.disabled = !allowed;
          hint.textContent = allowed ? 'К сохранению ' + included + ' из ' + review.items.length
            : 'Ничего не сохранено. Нажмите «Назад» и исправьте указанные ошибки.';
          foot.replaceChildren(hint, error, back, confirm);
          top();
        } catch (e) { error.textContent = e.message; }
        finally { busy = false; form.inert = false; back.disabled = false; preview.disabled = false; }
      } });
      form.onsubmit = e => e.preventDefault();
      edit();
    } catch (e) { stage.replaceChildren(title, e.message); }
  }
  begin();
  return { el: stage, foot, readonly: true, dirty: () => modified, busy: () => busy };
}

export const importActionCard = {
  id: 'importaction', title: 'Импортированные счета', newTitle: 'Импортированные счета', popout: false,
  get: async () => ({}), card: { heading: () => 'Импортированные счета' }, form: { build },
};
