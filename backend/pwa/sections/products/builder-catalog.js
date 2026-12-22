import { api, canEditSection, session } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { actions, busyBlock, button, empty, failBlock, hint, openCard, row, searchBox, stack, tabs, toast } from '../../ui/kit/index.js';
import { modules } from '../modules.js';
import { parts } from '../parts.js';
import { productForm } from './form-fields.js';
import { normalized, positionName } from './builder-model.js';

const types = [
  { key: 'module', label: 'Модуль', type: 'module' },
  { key: 'part', label: 'Деталь', type: 'material' },
  { key: 'product', label: 'Изделие', type: 'product' },
  { key: 'purchased', label: 'Покупное', type: 'material' },
  { key: 'fastener', label: 'Метизы', type: 'material' },
];
const limit = 40;

const position = (r, lineType) => ({
  lineType, refId: r.id, name: r.name, article: r.article || r.sku || '', unit: r.unit || 'шт', materialKind: r.materialKind || '',
});

async function lookup(kind, search, page, loadModules = () => api('/modules')) {
  if (kind === 'module') {
    const list = await loadModules();
    const words = normalized(search).split(' ');
    const items = list.filter(r => words.every(w => normalized([r.article, r.name].join(' ')).includes(w)));
    return { items: items.slice((page - 1) * limit, page * limit), more: page * limit < items.length };
  }
  const product = kind === 'product';
  const query = { search, page, limit };
  if (!product) {
    query.withParts = 1;
    if (kind !== 'purchased' && kind !== 'material') query.materialKind = kind;
  }
  const result = await api(product ? '/showcase' : '/materials', { query });
  const items = Array.isArray(result) ? result : result.items;
  return { items, more: page * (result.limit || limit) < result.total };
}

function validKind(kind, item) {
  if (item.status === 'archived' || item.deletedAt) return false;
  if (kind === 'product' || kind === 'module') return true;
  if (item.isProfile || item.materialKind === 'raw') return false;
  return item.materialKind === kind || (!item.materialKind && kind === 'purchased');
}

// До создания проверяем точное совпадение в каталоге, включая другие виды материала.
// При создании изделия повтор после частичного успеха продолжает уже выданный id.
async function checkExisting(type, body) {
  const article = body.article || body.sku;
  let page = 1;
  for (;;) {
    const { items, more } = await lookup(type, (article || body.name).trim(), page++);
    const match = items.find(r => article ? normalized(r.article || r.sku) === normalized(article)
      : normalized(r.name) === normalized(body.name));
    if (match) throw new Error('В каталоге уже есть «' + positionName(position(match, type)) + '». Вернитесь к поиску и проверьте карточку.');
    if (!more) break;
  }
}

function createEditor(spec, trigger, use, query) {
  const { key, type, label } = spec;
  let created, panel;
  const source = type === 'product' ? {
    id: 'products', newTitle: 'Новое изделие', form: productForm({ usePending: false, onSimilar: r => {
      if (!validKind(key, r) || panel.saving || !use(position(r, type))) return;
      panel.close();
    } }),
  } : type === 'module' ? modules : parts;
  const base = source.form;
  const form = {
    ...base,
    initial: async () => ({ ...(type === 'product' ? { status: 'draft', unit: 'шт', dimUnit: 'мм' } : await base.initial?.()), name: query }),
    closeAfterCreate: true,
    saveLabel: 'Создать и добавить',
    toBody: values => {
      const body = base.toBody(values, null);
      if (type === 'material') body.materialKind = key;
      return body;
    },
    create: async body => {
      if (!base.partial?.()) await checkExisting(type, body);
      created = await base.create(body);
      return created;
    },
  };
  panel = openCard({ ...source, newTitle: source === parts ? 'Новая позиция · ' + label : source.newTitle, form },
    { mode: 'create', parent: trigger }, {
      changed() {},
      close() {
        if (!created) return;
        use(position(created, type));
        toast('Карточка создана в каталоге. Сохраните состав, чтобы закрепить связь.');
      },
    });
}

const canCreate = ({ key, type }) => {
  if (type === 'module') return canEditSection(modules);
  if (type === 'product') return session.sees('products') && session.canEdit;
  return canEditSection(parts) && (key === 'part' || session.sees('stock'));
};

export function openBuilderCatalog(parent, { productId, target, part, check, add }) {
  const options = target ? types.filter(t => t.type === target.lineType &&
    (t.type !== 'material' || t.key === (target.materialKind || 'purchased'))) : types;
  if (!options.length) { toast('Для этой позиции недоступен подбор замен', { error: true }); return; }
  let spec = options[0], revision = 0, page = 1, panel;
  // /modules возвращает массив целиком. Повторный поиск остаётся локальным до закрытия подбора.
  let moduleList;
  const loadModules = () => moduleList ||= api('/modules').catch(error => { moduleList = null; throw error; });
  const results = h('div');
  const use = item => {
    const reason = reasonFor(item);
    if (reason) { toast(reason, { error: true }); return false; }
    revision++;
    search.destroy();
    panel.close();
    add(item);
    return true;
  };
  const reasonFor = item => !item.refId ? 'Не удалось определить карточку'
    : item.lineType === 'product' && item.refId === productId ? 'Это исходное изделие' : check(item);
  const search = searchBox({ label: 'Найти позицию', placeholder: 'Название или артикул', onSearch: () => show(1) });
  const kinds = tabs({ items: options, label: 'Что добавить', scroll: true, onChange: key => {
    spec = options.find(t => t.key === key);
    kinds.el.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    show(1);
  } });
  const creation = h('div');
  async function show(next) {
    const ticket = ++revision;
    const q = search.input.value.trim();
    page = next;
    results.replaceChildren(busyBlock('каталог'));
    creation.replaceChildren();
    try {
      const { items, more } = await lookup(spec.key, q, page, loadModules);
      if (ticket !== revision || q !== search.input.value.trim()) return;
      const visible = items.filter(r => validKind(spec.key, r) &&
        (target?.lineType !== 'material' || (r.materialKind || '') === (target.materialKind || '')));
      const rows = visible.map(r => {
        const item = position(r, spec.type);
        const reason = reasonFor(item);
        return row({ title: item.name, wrap: true, meta: [item.article, item.unit, reason].filter(Boolean).join(' · '),
          action: button({ label: target ? 'Разрешить' : 'Добавить', size: 'S', disabled: !!reason, title: reason || positionName(item), onClick: () => use(item) }) });
      });
      const pager = page > 1 || more ? actions(
        button({ label: 'Назад', size: 'S', disabled: page <= 1, onClick: () => show(page - 1) }),
        hint('Страница ' + page),
        button({ label: 'Дальше', size: 'S', disabled: !more, onClick: () => show(page + 1) })) : null;
      results.replaceChildren(stack(pager, ...rows, !rows.length && empty({ title: more ? 'На странице нет подходящих позиций' : 'Подходящих позиций нет' })));
      if (!target && canCreate(spec)) {
        creation.replaceChildren(stack(actions(button({ label: '+ Создать в каталоге', size: 'S',
          onClick: event => createEditor(spec, event.currentTarget, use, search.input.value.trim()) })),
        hint('Карточка сохранится сразу. Связь с изделием появится после сохранения состава.')));
      }
    } catch (e) {
      if (ticket === revision) results.replaceChildren(failBlock(e, () => show(page)));
    }
  }
  // Меняющийся запрос сразу исключает выбор из устаревшей выдачи.
  search.input.addEventListener('input', () => {
    if (search.input.value.trim()) { revision++; results.replaceChildren(); creation.replaceChildren(); }
  });
  const el = stack(hint(target ? 'Замена для «' + positionName(target) + '» · ' + target.unit : 'Часть · ' + part.name),
    options.length > 1 ? kinds.el : null, search.el, creation, results);
  panel = openCard({ id: 'builder-catalog', newTitle: target ? 'Разрешить замену' : 'Добавить позицию',
    form: { build: () => {
      show(1);
      requestAnimationFrame(() => { if (el.isConnected && !el.contains(document.activeElement)) search.focus(); });
      return { el, readonly: true, dirty: () => false, focus: search.focus };
    } } }, { mode: 'create', parent }, { changed() {}, close() { revision++; search.destroy(); } });
}
