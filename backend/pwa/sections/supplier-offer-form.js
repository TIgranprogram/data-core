import { h } from '../core/dom.js';
import { partnerAction } from './lookups.js';

export function offerFields({ refreshSuppliers, loadSuppliers, materialWidget }) {
  return {
    fields: async (r, material) => {
      if (!r) refreshSuppliers(); // каждый раз свежий список: поставщик мог появиться в «Контрагентах» только что
      const sups = r ? [] : await loadSuppliers();
      return [
        { section: 'Позиция', tone: 'main', fixed: true },
        // поставщика нет в списке — «Создать «…»» прямо из поля (как в заявке)
        ...(r ? [] : [{ key: 'supplierName', label: 'Поставщик', type: 'combo', required: true, wide: true, max: 200, options: sups.map((o) => o.label),
          extra: (t, shown, form) => partnerAction('supplier', t, sups.map((o) => o.label), (n) => { refreshSuppliers(); form.add(n); form.set('supplierName', n); }) }]),
        { key: 'article', label: 'Артикул поставщика', max: 100, hint: r ? undefined : 'Пусто — позиция узнаётся по нашему материалу' },
        { key: 'name', label: 'Название у поставщика', required: true, wide: true, max: 300 },
        { key: 'color', label: 'Цвет', max: 100 },
        { key: 'unit', label: 'Ед. изм.', max: 40 },
        { key: 'price', money: true, label: 'Цена, ₽', type: 'number', min: 0, hint: 'Изменение цены запишется в историю' },
        { key: 'priceDate', money: true, label: 'Дата цены', type: 'date' },
        { key: 'productUrl', label: 'Ссылка на товар', max: 1000, placeholder: 'https://…', wide: true },
        ...(r ? [{ key: 'optGroup', label: 'Группа', max: 100 }] : []),
        { section: 'Связь с нашим складом', tone: 'info', fixed: true },
        material ? { key: '_material', label: 'Наш материал', type: 'widget', wide: true, widget: () => ({ el: h('div', null, material.name), value: '' }) }
          : { key: 'material', label: 'Наш материал', type: 'widget', wide: true, widget: (v) => materialWidget(v, r) },
        { key: 'note', label: 'Примечание', type: 'textarea', wide: true, max: 500 },
      ];
    },
    toInitial: (r) => ({ ...r, article: r.vendorArticle || (r.article?.startsWith('manual:') ? '' : r.article), price: r.priceHint, priceDate: r.priceDate?.slice(0, 10), material: r.materialId || '' }),
    toBody: (v, row) => {
      const body = { name: v.name, color: v.color || '', unit: v.unit || '', note: v.note || '' };
      const price = v.price == null || v.price === '' ? null : Number(v.price);
      if ((v.productUrl || '') !== (row?.productUrl || '')) body.productUrl = v.productUrl || null;
      if (v.priceDate && v.priceDate !== row?.priceDate?.slice(0, 10)) body.priceDate = v.priceDate;
      if (row) {
        body.optGroup = v.optGroup || '';
        if (price !== null && price !== row.priceHint) body.price = price;
        if ((v.material || null) !== (row.materialId || null)) body.materialId = v.material || null;
        if (v.article && v.article !== row.article) body.article = v.article;
      } else {
        body.supplierName = v.supplierName;
        if (v.article) body.article = v.article;
        if (price !== null) body.price = price;
        if (v.material) body.materialId = v.material;
      }
      return body;
    },
  };
}
