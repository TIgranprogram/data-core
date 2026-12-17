import { api, session } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { date, money, qty } from '../../core/format.js';
import { current, go, patch } from '../../core/router.js';
import { badge, button, busyBlock, empty, enhanceSelect, failBlock, hint, readonlyGroup, row as kitRow, section, select, stack, table, toast, toastError } from '../../ui/kit/index.js';
import { kindName, kindNorm } from '../../core/passport-kinds.js';
import { loadBookTemplate } from '../passports/book-template.js';
import { jointsText } from '../passports/traits.js';
import { suggestLink } from '../../ui/composition-suggest.js';
import { warnCard } from '../../ui/kit/screens/blocks.js';
import { clearNoteWarning, resetPdCategory } from './data.js';
import { productTypeLine } from '../passports/common.js';
import { setCompositionTarget } from '../composition.js';

/* Блоки правой панели изделия (вид): примечание-предупреждение, состав, документация, «В заказах», тип паспорта.
 * ПМ-1 (2026-11-06): каждый блок — свёрнутая секция kit.section с числом; пустой — одна строка внутри. */
const none = (text) => h('p', { class: 'muted small' }, text);
const revealComposition = new WeakSet();

/** Одно открытие нужного блока для текущего экземпляра карточки. */
export function showProductComposition(row, ctx) {
  if (!ctx?.openTab) return;
  revealComposition.add(row);
  ctx.openTab('comp');
}

export function editProductComposition(row) {
  setCompositionTarget(row);
  patch({ of: 'composition', new: '1', open: undefined });
}

export const STATUS = { draft: 'без цены', active: 'в продаже', new: 'новое', archived: 'архив' };
export const dims = (d) => (d ? `${['length', 'width', 'height'].map((k) => (d[k] ? qty(d[k]) : '—')).join(' × ')} ${d.unit || 'мм'}` : null);
export { grp } from '../../ui/kit/index.js';

/** Тип паспорта в карточке (только чтение): своё у изделия, из группы/вида, не задан. Задаётся в группе или виде изделия (C103). */
export function passportCatView(r, ctx) {
  const reset = session.canEdit ? async () => {
    try { const fresh = await resetPdCategory(r); toast('Тип паспорта теперь берётся из группы'); ctx?.setRow?.(fresh); } catch (e) { toastError(e); }
  } : null;
  return productTypeLine(r, { onReset: reset });
}

// Пометка скрипта переноса каталога («⚠ Проверить …»): напоминание, не мастер объединения.
// Кнопки: открыть похожий артикул (если указан) · «Это разные» — только снять ⚠ из примечания.
export function warnNote(r) {
  if (!r.notes || !r.notes.startsWith('⚠')) return null;
  const rest = r.notes.split('\n').filter((l) => !l.trim().startsWith('⚠')).join('\n').trim();
  const warnLines = r.notes.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('⚠'));
  const skuHit = warnLines.join(' ').match(/\b(\d[\w.-]{1,20})\s*[«"]/);
  const otherSku = skuHit?.[1] || '';
  const acts = [];
  let box = null;
  if (otherSku) acts.push({ label: `Открыть ${otherSku}`, run: () => go('products', { search: otherSku }) });
  if (session.canEdit) {
    acts.push({ label: 'Это разные — убрать пометку', run: async () => { try { await clearNoteWarning(r, rest); box?.remove(); toast('Пометка снята'); } catch (er) { toastError(er, 'снять пометку'); } } });
  }
  box = warnCard({ tone: 'warn', title: warnLines.join(' · '),
    sub: 'Напоминание после загрузки каталога, не кнопка «объединить». Сравните карточки сами; лишнее удалите в списке «Продукция».', actions: acts });
  return box;
}

// «Состав» (БЗ-5): материалы склада, из которых сделано изделие; правка — в правой панели.
// Себестоимость материалов (тем, кто видит деньги): цена — последняя закупка, иначе справочник материалов
export function compositionBlock(r) {
  const reveal = revealComposition.delete(r);
  const items = r.composition || [];
  const edit = !r.usesBuilder && session.canEdit && (reveal || !items.length) ? button({ label: 'Изменить состав', size: 'S', onClick: () => editProductComposition(r) }) : null;
  const cost = session.canMoney ? r.cost : null;
  // СИ: строки трёх видов; цена — по виду и ссылке (материал — закупка/справочник, изделие — по его составу)
  const price = new Map((cost?.lines || []).map((x) => [`${x.lineType || 'material'}:${x.refId || x.materialId}`, x]));
  const priceText = (l) => {
    const p = price.get(`${l.lineType || 'material'}:${l.refId || l.materialId}`);
    if (!cost || l.raw) return '—';
    if (!p || p.price == null) return 'Нет цены';
    const src = p.source === 'reference' ? 'справочник' : p.source === 'composition' ? `по составу${p.partial ? ', не всё с ценой' : ''}` : p.date ? `закупка ${date(p.date)}` : '';
    return stack(h('span', null, money(p.sum)), hint([`${money(p.price)}/${l.unit}`, src].filter(Boolean).join(' · ')));
  };
  const linesTable = (title, list) => table({ label: title, cls: 'k-card-rows', columns: [
    { label: 'Позиция', wrap: true }, { label: 'Кол-во', num: true }, ...(cost ? [{ label: 'Сумма', num: true, money: true, wrap: true }] : []),
  ], rows: list.map((l) => ({ cells: [
    h('div', null, h('b', null, l.name), l.article ? hint(l.article) : null,
      l.lineType === 'product' && l.children?.length ? h('details', { class: 'comp-nested' }, h('summary', null, `Его состав: ${l.children.length}`),
        h('ul', null, ...l.children.map((c) => h('li', null, `${c.name} · ${qty(c.quantity)} ${c.unit}`)))) : null),
    `${qty(l.quantity)} ${l.unit || ''}`.trim(), ...(cost ? [priceText(l)] : []),
  ] })) });
  // 2026-11-10 (пользователь: «закинул всё в состав пачкой»): разделы по виду строки — модули, детали, метизы, покупные, сырьё
  const KINDS = [
    ['Модули', (l) => l.lineType === 'module' || l.raw], ['Изделия', (l) => l.lineType === 'product'],
    ['Детали', (l) => l.kind === 'part'], ['Метизы', (l) => l.kind === 'fastener'], ['Покупные изделия', (l) => l.kind === 'purchased'],
    ['Сырьё (лист, труба)', (l) => l.kind === 'raw'],
  ];
  const left = new Set(items);
  const groups = KINDS.map(([title, ok]) => { const list = items.filter((l) => left.has(l) && ok(l)); list.forEach((l) => left.delete(l)); return [title, list]; });
  groups.push(['Материалы', [...left]]);
  const shown = groups.filter(([, l]) => l.length);
  const block = section({ title: 'Состав изделия', tone: 'neutral', open: true, body: [
    edit,
    items.length ? stack(...shown.map(([title, list], i) => section({ title, count: list.length, plain: true,
      open: i === 0 || list.length <= 10, body: linesTable(title, list) }))) : none('Состав пока пуст.'),
    cost ? h('p', null, h('b', null, `Себестоимость ≈ ${money(cost.total)}`),
      h('span', { class: 'muted' }, cost.missing ? ` · без цены: ${cost.missing} — в сумму не вошли` : ' · материалы — по последним закупкам, изделия — по их составу')) : null] });
  if (reveal) requestAnimationFrame(() => {
    if (!block.isConnected) return;
    const target = edit || block.querySelector('summary');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  });
  return block;
}

/** Ячейка «Заказ» в истории паспортов изделия (C063): номер + переход в заказ. */
function orderCell(x) {
  const no = String(x.orderNo || x.productionNo || '').trim();
  const oid = x.salesOrderId ? String(x.salesOrderId) : '';
  if (!no && !oid) return '—';
  const label = no ? `№ ${no}` : 'Заказ';
  if (!oid) return label;
  return h('a', { href: `#salesorders?open=${oid}`, onClick: (e) => e.stopPropagation() }, label);
}

/** Ссылка на книжку сохраняет открытое изделие и параметры списка. */
export function openPassportTemplate(row) {
  if (current().section === 'products') patch({ templateFor: row.id, bookFor: undefined });
  else go('products', { templateFor: row.id });
}

/** Вкладка «Паспорт»: сведения и таблица выпущенных — только чтение; выпуск, загрузка, правка шаблона — в «⋯» шапки (C119). */
export function passportPane(row, ctx) {
  const host = stack(busyBlock('паспорт изделия', { retry: paint }));
  async function paint() {
    let check = null;
    let category = row.passportCategory?.code || row.passportDefaults?.passportCategory || '';
    if (session.canEdit) {
      try {
        const tpl = await loadBookTemplate(row.id);
        check = tpl.readiness;
        category = tpl.passportCategory;
      } catch (e) {
        host.replaceChildren(failBlock(e, paint, { text: 'Паспорт изделия не проверился' }));
        return;
      }
    }
    const slots = [...(check?.imageSlots || []), ...(check?.requiredImages || [])].map(kindNorm).filter(Boolean);
    const uniq = [...new Set(slots)];
    const lack = (check?.missing || []).filter((m) => String(m?.key || '').startsWith('img_')).map((m) => kindNorm(m.key.slice(4)));
    const lackIn = lack.filter((k) => uniq.includes(k));
    const have = Math.max(0, uniq.length - lackIn.length);
    const names = [...new Set(lackIn)].map(kindName).join(', ');
    const draw = !category
      ? hint('Тип паспорта не задан: его задают в группе изделия или в виде изделия', 'warn')
      : uniq.length
        ? hint(`Рисунки: ${have} из ${uniq.length}` + (names ? ` · не хватает: ${names}` : ''))
        : hint('Рисунки не требуются');
    const n = (check?.missing || []).length;
    const ready = !check ? null : check.ready ? badge('Упрощённый шаблон готов', 'ok') : hint(`Упрощённый шаблон: не хватает ${n}`, 'warn');
    const card = section({
      title: 'Паспорт', fixed: true, tone: 'info',
      body: [
        readonlyGroup({ title: 'Паспорт', rows: [
          ['Тип паспорта', passportCatView(row, ctx)],
          ['Гарантия', row.passportDefaults?.warrantyMonths ? `${row.passportDefaults.warrantyMonths} мес.` : null],
          ['Срок службы', row.passportDefaults?.serviceLifeYears ? `${row.passportDefaults.serviceLifeYears} лет` : null],
          ['Как соединено', jointsText(row.passportDefaults?.joints) || null],
          ['Поставляется разобранным', row.passportDefaults?.isKit ? 'да' : null],
        ] }),
        check ? draw : null, ready,
        session.canEdit ? button({ label: 'Открыть шаблон', size: 'S', onClick: () => openPassportTemplate(row) }) : null,
      ],
    });
    let items = row.passports?.items || [];
    let total = row.passports?.total || items.length;
    try {
      const d = await api('/passports', { query: { productId: row.id, status: 'issued', limit: 50 } });
      if (Array.isArray(d?.items)) {
        const prev = new Map((row.passports?.items || []).map((x) => [String(x.id), x]));
        items = d.items.map((x) => {
          const s = prev.get(String(x.id)) || {};
          return { ...s, ...x, printSource: x.printSource || s.printSource, printFile: x.printFile || s.printFile, supplierOrg: x.supplierOrg || s.supplierOrg, supplier: x.supplier || s.supplier, productCode: x.productCode || s.productCode };
        });
        total = d.total ?? items.length;
      }
    } catch { /* список карточки изделия */ }
    items = items.filter((x) => x.status !== 'annulled' && x.status !== 'draft' && !String(x.passportNumber || '').startsWith('draft-'));
    const firmName = (x) => x.supplierOrg?.name || x.supplier || '';
    const fromFile = (x) => x.printSource === 'file' || !!x.printFile?.hasFile;
    const firms = [...new Set(items.map(firmName).filter(Boolean))];
    let firmFilter = '';
    const showIssued = () => {
      const shown = firmFilter ? items.filter((x) => firmName(x) === firmFilter) : items;
      const firmSel = firms.length > 1 ? select({ label: 'Фирма', value: firmFilter, options: [['', 'Все фирмы'], ...firms.map((n) => [n, n])], onChange: (v) => { firmFilter = v; showIssued(); } }) : null;
      const filter = firmSel ? h('label', { class: 'field' }, h('span', null, 'Фирма'), firmSel) : null;
      const issued = shown.length
        ? table({
          label: 'Выпущенные паспорта', clickable: true, cls: 'k-table-stack',
          columns: [
            { label: '№', nowrap: true }, { label: 'Заводской №', nowrap: true }, { label: 'Заказ', wrap: true },
            { label: 'Фирма', wrap: true }, { label: 'Источник' },
            { label: 'Дата', nowrap: true }, { label: 'Заказчик', hide: true },
          ],
          rows: shown.map((x) => ({
            // C141: клик по выпущенному — сразу книжка (карточка архива не основной путь правки)
            onClick: async () => {
              const { openBookEditor } = await import('../passports/book-editor.js');
              openBookEditor(x, { onClose: () => paint().catch(() => {}) });
            },
            cells: [
              (x.passportNumber && !String(x.passportNumber).startsWith('draft-') ? x.passportNumber : '—'),
              x.productCode || '—',
              orderCell(x),
              firmName(x) || '—',
              fromFile(x) ? badge('Файл', 'info') : badge('С сайта', 'ok'),
              date(x.date) || '—',
              x.customer || x.customerName || '—',
            ],
          })),
        })
        : stack(
          empty({
            title: firmFilter ? 'Нет паспортов этой фирмы' : 'По этой модели паспортов ещё нет',
            hint: firmFilter ? undefined : '«Готовность шаблона» — данные. Файл появится после выпуска (без заказа и без договора).',
          }),
        );
      const more = total > items.length ? hint(`показаны последние ${items.length}`) : null;
      host.replaceChildren(card, filter, issued, more);
      if (firmSel) enhanceSelect(firmSel);
    };
    showIssued();
  }
  paint();
  return host;
}

// «Где в заказах» (БЗ-5): позиции заказов с этим изделием (по ссылке или по совпадению названия) — только просмотр
export function inOrders(r) {
  const items = r.orderLines || [];
  if (!items.length) return section({ title: 'В заказах', tone: 'neutral', open: true, body: none('Изделие ещё не встречается в заказах') });
  const orders = new Map();
  for (const line of items) {
    if (!orders.has(line.orderId)) orders.set(line.orderId, []);
    orders.get(line.orderId).push(line);
  }
  return stack(h('h3', null, 'Заказы с этим изделием'), ...Array.from(orders.values(), (lines, i) => {
    const first = lines[0];
    const title = first.orderNo ? `Заказ № ${first.orderNo}` : 'Заказ без номера';
    return section({ title, sub: first.customer || null, count: lines.length, plain: true, open: i === 0, body: [
      h('ul', { class: 'timeline' }, ...lines.map((l) => h('li', null,
        h('span', null, l.qty != null ? `${qty(l.qty)} шт.` : 'Количество не указано'),
        h('span', { class: 'muted' }, [l.color, l.size, l.shipDate ? 'Отгрузка ' + date(l.shipDate) : ''].filter(Boolean).join(' · ')),
        !l.linked ? hint('Совпало название — связь не подтверждена') : null,
        l.linked ? suggestLink(l.id) : null))),
      h('a', { class: 'ref-orders', href: '#salesorders?open=' + encodeURIComponent(first.orderId) }, 'Открыть заказ'),
    ] });
  }));
}

/** Варианты изделия (ВР): основное и другие варианты семейства — размеры, цвет; переход по ссылке. */
export function variantsBlock(r) {
  const items = r.variants || [];
  if (!items.length) return null;
  return section({ title: 'Другие варианты', tone: 'info', count: items.length, body:
    h('ul', { class: 'timeline' }, ...items.map((v) => h('li', null,
      h('a', { href: '#products?open=' + v.id }, `арт. ${v.sku || '—'}`),
      h('span', { class: 'muted clip' }, [v.isBase ? 'основное' : '', v.name, dims(v.dimensions), (v.colors || []).join(', ')].filter(Boolean).join(' · '))))) });
}
