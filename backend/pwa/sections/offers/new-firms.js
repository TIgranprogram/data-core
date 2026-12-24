import { api, session } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { money, parseNum } from '../../core/format.js';
import { button, card, errText, hint, stack, textInput } from '../../ui/kit/index.js';
import { createPack } from './funnel/api.js';
import { allowed } from './project-entry.js';
import { templateEndpoint } from './project-template.js';

// Сервер применяет наценку до умножения на количество, за исключением доставки.
function price(item, pct) {
  const legacy = !item.lineKind && !item.productId && /^(?:доставка|транспортные услуги|услуги (?:по )?доставк[еи])(?=$|[^а-яё])/iu.test(item.productName?.trim() || '');
  if (!pct || item.unitPrice == null || item.lineKind === 'delivery' || legacy) return item.unitPrice;
  return Math.round(item.unitPrice * (100 + pct) / 100);
}

function amount(items, pct) {
  const missing = items.filter(i => i.unitPrice == null).length;
  if (!items.length || items.length === missing) return '—';
  const cents = items.reduce((s, i) => s + Math.round((price(i, pct) ?? 0) * i.quantity * 100), 0);
  return money(cents / 100) + (missing ? ' · без цены ' + missing : '');
}

const valid = n => Number.isFinite(n) && n >= -50 && n <= 200;
const common = new Set(['customer', 'counterpartyId', 'title', 'date', 'validUntil', 'items', 'prepaymentPercent',
  'productionDays', 'deliveryDays', 'objectName', 'delivery', 'terms', 'notes']);

export function newFirms(companies, onChange) {
  let items = [];
  const first = companies.find(c => c.hasBlank) || companies[0];
  const rows = companies.map(company => {
    const check = textInput({ type: 'checkbox', label: company.name }).input;
    check.checked = company === first;
    const input = textInput({ inputmode: 'decimal', value: '0', max: 8, label: 'Наценка для ' + company.name + ', %' }).input;
    const total = h('strong', { class: 'num' });
    const pct = () => parseNum(input.value);
    const el = h('div', { 'data-offer-new-firm': '' },
      h('label', null, check, ' ', company.name), h('label', null, 'Наценка ', input, ' %'), total);
    const tile = card({ variant: 'table', body: el });
    function paint() {
      const bad = check.checked && !valid(pct());
      input.disabled = !check.checked;
      input.setAttribute('aria-invalid', String(bad));
      total.textContent = !check.checked || !session.canMoney ? '—' : bad ? '−50…200 %' : amount(items, pct());
      el.toggleAttribute('data-selected', check.checked);
      tile.classList.toggle('k-toned', check.checked);
      tile.classList.toggle('tone-ok', check.checked);
    }
    const change = () => { paint(); onChange?.(); };
    check.addEventListener('change', change);
    input.addEventListener('input', change);
    paint();
    return { company, check, pct, el: tile, paint };
  });
  const selected = () => rows.filter(r => r.check.checked);
  const picked = () => selected().map(r => ({ companyId: r.company.id, markupPercent: r.pct() }));
  const el = h('div', { 'data-offer-new-firms': '' }, rows.map(r => r.el));
  function refresh(lines) { items = lines; rows.forEach(r => r.paint()); }

  async function submit(body) {
    if (!session.canEditOrders || !session.canMoney || !session.sees('offers')) throw new Error('Для создания КП нужны права на изменение и доступ к суммам.');
    const firms = picked();
    if (!firms.length || firms.length > 10) throw new Error('Отметьте от одной до десяти фирм.');
    if (firms.some(f => !valid(f.markupPercent))) throw new Error('Укажите наценку от −50 до 200 %.');
    const data = Object.fromEntries(Object.entries(body).filter(([k, v]) => k !== 'companyId' && v != null && v !== ''));
    if (firms.length === 1) {
      const { companyId, markupPercent } = firms[0];
      if (markupPercent && data.items.some(i => i.sourceLine)) throw new Error('Нельзя изменить исходные цены документа.');
      const lines = data.items.map(i => ({ ...i, unitPrice: price(i, markupPercent) }));
      return api('/offers', { method: 'POST', body: { ...data, companyId, items: lines } });
    }
    const unavailable = selected().filter(r => !r.company.hasBlank);
    if (unavailable.length) throw new Error('Для пакета нужен бланк каждой фирмы. Загрузите бланк для ' + unavailable.map(r => r.company.name).join(', '));
    if (Object.keys(data).some(k => !common.has(k))) throw new Error('Для нескольких фирм НДС, оформление и бланки берутся из шаблонов. Сбросьте особые настройки или выберите одну фирму.');
    const result = await createPack({ ...data, companies: firms });
    return result.items[0];
  }
  return { el, refresh, picked, submit };
}

export function newTemplates(companies) {
  const cards = companies.map(c => {
    const details = stack();
    async function show() {
      if (!allowed()) return;
      details.replaceChildren(hint('Загружаем шаблон…'));
      try {
        const { template: t } = await api(templateEndpoint(c.id));
        const layout = { classic: 'Таблица', compact: 'Письмо', photo: 'Фотолист' }[t.layout];
        const terms = [['Оплата', t.payment], ['Поставка', t.delivery], ['Гарантия', t.warranty], ['Реквизиты', t.details]]
          .filter(([, value]) => value?.trim());
        details.replaceChildren(h('strong', null, layout || 'Макет фирмы'),
          ...terms.map(([label, value]) => h('div', null, h('b', null, label), h('div', null, value))),
          ...(terms.length ? [] : [hint('Условия не указаны')]));
      } catch (e) {
        details.replaceChildren(hint(errText(e), 'danger'), button({ label: 'Повторить', size: 'S', onClick: show }));
      }
    }
    if (allowed()) show();
    return card({ variant: 'table', body: stack(h('strong', null, c.name),
      hint(c.hasBlank ? 'Бланк загружен' : 'Нет бланка для пакета'), details) });
  });
  return h('div', { 'data-offer-new-templates': '' }, cards);
}
