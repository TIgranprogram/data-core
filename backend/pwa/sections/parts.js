import { workTypes } from './work-route.js';
import { table } from '../ui/kit/table.js';
import { qty } from '../core/format.js';
import { api, session } from '../core/api.js';
import { h } from '../core/dom.js';
import { patch } from '../core/router.js';
import { sku as kitSku, stack } from '../ui/kit/index.js';
import { screenCard } from '../ui/kit/screens/card.js';
import { partWorkBlock } from './part-work.js';
import { buildCompForm, compositionPeek, fillComposition } from './comp-editor.js';
import { catalogPhotoBlock, catalogPhotoColumn, catalogWhereUsed } from './catalog-entry-blocks.js';

/*
 * «Детали» (C142): materials с materialKind=part.
 * Список — поиск, категория, карточка. Сервер сортирует по имени.
 * На карточке — заготовка (только сырьё) и виды работ.
 */

const canWrite = () => (['admin', 'manager'].includes(session.role) || session.user?.isOwner === true) && session.sees('parts');
const asList = (resp) => (Array.isArray(resp) ? resp : (resp?.items || []));
const categoryIdOf = (r) => String(r?.categoryId?.id || r?.categoryId?._id || r?.categoryId || '');
const categoryOptions = async (row) => {
  const options = asList(await api('/categories', { query: { type: 'material' } }))
    .map((c) => ({ value: String(c.id || c._id), label: c.name || c.fullPath || 'Категория' }));
  const id = categoryIdOf(row);
  if (id && !options.some((o) => o.value === id)) options.push({ value: id, label: catName(row) || 'Ранее выбранная категория' });
  return options;
};
const catName = (m) => {
  const c = m?.categoryId;
  if (c && typeof c === 'object') return c.name || c.fullPath || '';
  return m?.categoryName || '';
};

const dimensionNames = { length: 'Длина', width: 'Ширина', height: 'Высота', thickness: 'Толщина', diameter: 'Диаметр', depth: 'Глубина' };
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 });
// Как в stock/weight.ts, у старых записей без отметки kg вес хранится в граммах.
const mass = (r) => r.weightKg > 0 ? number.format(r.weightUnit === 'kg' ? r.weightKg : r.weightKg / 1000) : '—';
const material = (r) => [r.assortment, r.materialGrade, r.standardRef].filter(Boolean).join(' · ');
function size(r) {
  const values = (r.dimensions || []).filter(d => Object.hasOwn(dimensionNames, d.type) && d.value > 0);
  if (!values.length) return null;
  return h('dl', { class: 'part-dimensions' }, values.map(d => h('div', null,
    h('dt', null, dimensionNames[d.type]), h('dd', null, number.format(d.value) + ' мм'))));
}
const facts = (pairs) => h('dl', { class: 'part-facts' }, pairs
  .filter(([, value]) => value != null && value !== '')
  .map(([label, value, wide]) => h('div', wide ? { class: 'part-wide' } : null, h('dt', null, label), h('dd', null, value instanceof Node ? value : String(value)))));

function summary(r) {
  return h('div', { class: 'part-summary' }, h('div', { class: 'part-photo' }, catalogPhotoColumn.render(r)), facts([
    ['Категория', catName(r) || 'Без категории'], ['Масса, кг', mass(r)], ['Единица', r.unit || '—'],
    ['Цвета', r.colors?.join(', ')], ['Состояние', r.pdm?.state], ['Версия', r.pdm?.version],
    ['Размеры', size(r) || 'Не указаны', true], ['Материал', material(r) || 'Не указан', true],
    ['Описание', r.description || (r.fullName !== r.name ? r.fullName : '') || 'Нет описания', true],
    ['Примечание', r.notes, true],
  ]));
}

function documents(r) {
  const { path, fileId, version, configuration, state, syncedAt } = r.pdm || {};
  const name = path?.split(/[\\/]/).pop();
  const date = syncedAt && new Date(syncedAt);
  const fields = [
    ['Файл', name], ['Код PDM', r.pdmCode], ['Номер файла', fileId],
    ['Версия', version], ['Состояние', state], ['Конфигурация', configuration],
    ['Синхронизация', date && Number.isFinite(date.getTime()) ? date.toLocaleString('ru-RU') : null],
  ];
  return fields.some(([, value]) => value != null && value !== '') ? facts(fields) : h('p', null, 'Сведения о документах PDM отсутствуют.');
}

let blankId = null;

/** Правая панель заготовки: в деталь входит только сырьё. */
export const partBlank = {
  id: 'partblank',
  title: 'Заготовка детали',
  newTitle: 'Заготовка детали',
  noun: 'заготовка',
  entityType: 'Material',
  canEdit: canWrite,
  card: { heading: () => 'Заготовка' },
  form: {
    saveLabel: 'Готово',
    closeAfterCreate: true,
    build: () => {
      if (!blankId) throw new Error('Откройте деталь и нажмите «Изменить заготовку»');
      return buildCompForm({
        ownerId: blankId, base: '/materials', kindIds: [{ id: 'raw', label: 'Сырьё', lineType: 'material' }],
        intro: 'Заготовка — сырьё на одну деталь. Деталь, модуль и покупное сюда не входят.',
      });
    },
    toBody: (v) => v,
    create: async () => ({}),
  },
};

const openBlank = (row) => { blankId = row.id; patch({ of: 'partblank', new: '1', open: undefined }); };

export const parts = {
  id: 'parts',
  kind: 'Деталь',
  title: 'Детали',
  newTitle: 'Новая деталь',
  noun: 'деталь',
  entityType: 'Material',
  canEdit: canWrite,
  get: (id) => api(`/materials/${id}`),

  list: {
    registry: {
      label: 'По категориям', group: (r) => catName(r) || 'Без категории',
      tabs: (r) => [
        { label: 'Основное', render: () => summary(r) },
        { label: 'Сырьё', render: () => {
          const host = h('div');
          fillComposition(host, { base: '/materials', id: r.id, emptyHint: 'Заготовка пока не указана.' });
          return host;
        } },
        { label: 'Работы', render: () => {
          if (!r.workTypes?.length) return h('p', null, 'Работы пока не указаны.');
          const host = h('div', null, 'Загружаю работы…');
          workTypes().then((types) => host.replaceChildren(table({
            columns: [{ label: 'Вид работы' }, { label: 'Часов на единицу', num: true }, { label: 'Дней в плане', num: true }],
            rows: r.workTypes.map((w) => ({ cells: [
              types.find((t) => t.value === String(w.workTypeId))?.label || 'Название недоступно',
              w.hours != null ? qty(w.hours) : '—', w.days != null ? qty(w.days) : 'По виду работы',
            ] })),
          }))).catch(() => host.replaceChildren('Не удалось загрузить работы. Откройте вкладку ещё раз.'));
          return host;
        } },
        { label: 'Документы', render: () => documents(r) },
        { label: 'Где используется', render: () => catalogWhereUsed('/materials', r.id, { inline: true }) },
      ],
    },
    path: '/materials',
    sortDefault: 'name',
    viewKey: 'parts',
    export: false,
    createLabel: 'Деталь',
    searchPlaceholder: 'Название или обозначение…',
    emptyText: 'Деталей пока нет.',
    emptyHint: 'Нажмите «+ Деталь»: название и обозначение. Это не «части» паспорта.',
    sidebar: true,
    limit: 50,
    query: () => ({ materialKind: 'part' }),
    filters: [
      { key: 'categoryId', label: 'Категория', allLabel: 'Все категории', type: 'select', options: async () => asList(await api('/categories', { query: { type: 'material' } }).catch(() => [])).map((c) => ({ value: String(c.id || c._id), label: c.name || c.fullPath || 'Категория' })) },
    ],
    columns: [
      { ...catalogPhotoColumn, cls: 'pic-cell part-thumb' },
      { key: 'article', label: 'Обозначение', cls: 'nowrap', render: (r) => kitSku(r.article) },
      { key: 'name', label: 'Название', cls: 'name-2', render: (r) => h('span', { title: r.name }, r.name || '') },
      { key: 'grade', label: 'Материал', cls: 'name-2 md-hide', render: (r) => material(r) || '—' },
      { key: 'mass', label: 'Масса, кг', cls: 'num nowrap', render: mass },
    ],
    card: {
      title: (r) => r.name || 'Без имени',
      sub: (r) => [r.article, catName(r), r.unit].filter(Boolean).join(' · '),
      side: () => [],
    },
  },

  card: {
    ...screenCard({
      title: (r) => [kitSku(r.article), r.article ? ' ' : null, r.name],
      sub: (r) => 'Деталь',
      facts: (r) => [
        ['Обозначение', r.article],
        ['Категория', catName(r)],
        ['Единица', r.unit],
        ['Масса, кг', mass(r)], ['Размеры', size(r)],
        ['Марка', r.materialGrade],
        ['Сортамент', r.assortment],
        ['Стандарт', r.standardRef],
        ['Описание', r.description], ['Примечание', r.notes], ['Цвета', r.colors?.join(', ')],
      ],
      body: (r) => stack(
        catalogPhotoBlock(r),
        compositionPeek({
          id: r.id, base: '/materials', title: 'Заготовка', label: 'Показать заготовку',
          hintText: 'Сырьё, из которого делаем деталь. Правка — в меню «Изменить заготовку».',
          emptyHint: 'Заготовки нет. Добавьте сырьё кнопкой «Изменить заготовку».',
        }),
        catalogWhereUsed('/materials', r.id),
        partWorkBlock(r),
      ),
      menu: () => [
        canWrite() && { label: 'Изменить', title: 'Название и обозначение', run: (_row, ctx) => ctx.edit() },
        canWrite() && { label: 'Изменить заготовку', title: 'Какое сырьё и сколько на 1 деталь', run: (row) => openBlank(row) },
      ],
    }),
  },

  form: {
    fields: async (row) => [
      { key: 'name', label: 'Название', required: true, max: 256, wide: true },
      { key: 'article', label: 'Обозначение', required: true, max: 64 },
      { key: 'unit', label: 'Единица', required: true, max: 32 },
      { key: 'categoryId', label: 'Категория', type: 'select', choose: true, options: await categoryOptions(row) },
    ],
    initial: () => ({ unit: 'шт' }),
    toInitial: (r) => ({ name: r.name || '', article: r.article || '', unit: r.unit || 'шт', categoryId: categoryIdOf(r) }),
    toBody: (v, row) => {
      const name = String(v.name || '').trim();
      const article = String(v.article || '').trim();
      const unit = String(v.unit || '').trim();
      if (!name) throw new Error('Впишите название');
      if (!article) throw new Error('Впишите обозначение');
      if (!unit) throw new Error('Впишите единицу');
      const category = row && (v.categoryId || '') === categoryIdOf(row) ? {} : { categoryId: v.categoryId || null };
      return { name, article, unit, materialKind: 'part', ...category };
    },
    create: (body) => api('/materials', { method: 'POST', body }),
    update: (id, body) => api(`/materials/${id}`, { method: 'PATCH', body }),
  },
};
