import { api } from '../core/api.js';
import { catalogDictRows } from './products/catalog-membership.js';

export const productDictKeys = ['productSections', 'productGroups'];
export async function loadMenu(key, record) {
  const menu = await api('/dicts');
  const entries = menu.items.flatMap(group => group.items);
  await Promise.all(productDictKeys.map(async (k) => {
    const entry = entries.find(item => item.key === k);
    if (!entry) return;
    try {
      const d = await (k === key ? record : api('/dicts/' + k));
      entry.count = catalogDictRows(k, d.items, d.dict.refs?.productSections).length;
    } catch { entry.count = null; }
  }));
  return menu;
}
