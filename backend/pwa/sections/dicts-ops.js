import { api, captureRequestSession } from '../core/api.js';
import { h } from '../core/dom.js';
import { busyBtn, failBlock } from '../ui/kit/busy.js';
import { qty } from '../core/format.js';
import { current, go, patch } from '../core/router.js';
import { confirmDlg, modal } from '../ui/kit/dialog.js';
import { toast, toastError } from '../ui/kit/toast.js';
import { button, select, enhanceSelect, section, actions, badge, row, hint as hintKit } from '../ui/kit/index.js';
import { catalogSection, catalogGroup } from './products/catalog-membership.js';
import { lookups } from './lookups.js';

const idKey = (id) => /^[a-f\d]{24}$/i.test(String(id)) ? String(id).toLowerCase() : String(id);

export function dictMergeTargets(items, sourceId) {
  const id = idKey(sourceId);
  const source = items.find(row => idKey(row.id) === id);
  if (typeof source?.mergeScope !== 'string' || source.mergeBlocked) return [];
  return items.filter(row => idKey(row.id) !== id && row.mergeScope === source.mergeScope
    && !(Object.hasOwn(row, 'mergeTargetBlocked') ? row.mergeTargetBlocked : row.mergeBlocked));
}

export function dictDuplicateCounts(items) {
  const groups = new Map();
  for (const item of items) {
    if (!item.duplicateKey) continue;
    const ids = groups.get(item.duplicateKey) || [];
    ids.push(item.id);
    groups.set(item.duplicateKey, ids);
  }
  return new Map([...groups.values()].filter(ids => ids.length > 1).flatMap(ids => ids.map(id => [id, ids.length])));
}

/** Объединить дубль: всё связанное перейдёт к выбранному, этот — в корзину. */
export async function mergeDialog(key, r, ctx) {
  const path = `/dicts/${key}`;
  if (r.mergeBlocked) return;
  const request = captureRequestSession('POST');
  let targets;
  try {
    const { items, dict: meta } = await api(path, { signal: request.signal });
    request.check();
    if ((current().params.d || 'categories') !== key) return;
    if (meta.mergeBlocked) { toast(meta.mergeBlocked); return; }
    targets = dictMergeTargets(items, r.id);
  } catch (e) { toastError(e, 'загрузить цели объединения'); return; }
  if (!targets.length) { toast('Нет доступных записей в той же области.'); return; }
  const sel = enhanceSelect(select({ options: [['', 'Выберите запись'], ...targets.map((x) => [x.id, x.name])], label: 'Оставить' }));
  const done = await modal({
    title: 'Объединить «' + r.name + '»',
    okText: 'Объединить',
    signal: request.signal,
    body: h('div', null,
      hintKit(`Это то же самое, что другое значение (дубль, другое написание)? Всё, где используется «${r.name}», перейдёт к выбранному, а «${r.name}» уйдёт в корзину.`),
      h('label', { class: 'field' }, h('span', null, 'Оставить'), sel)),
    onOk: async () => {
      const target = targets.find((item) => String(item.id) === sel.value);
      if (!target) throw new Error('Выберите, с чем объединить');
      if ((current().params.d || 'categories') !== key) throw new Error('Откройте справочник заново.');
      request.check();
      return api(`${path}/${r.id}/merge`, { method: 'POST', signal: request.signal, body: { intoId: target.id, expectedTargetUpdatedAt: target.updatedAt ?? null } });
    },
  });
  if (done && (current().params.d || 'categories') === key) { toast(`Объединено: перенесено записей — ${done.moved}`); lookups.reset?.(); ctx.close(); window.dispatchEvent(new CustomEvent('data-changed')); patch({ of: 'dict', open: done.id }); }
}
const sectionNames = (refs) => new Map(refs.map(row => [String(row.value), row.label]));

export async function updateCatalogDict(key, id, body, row) {
  const request = captureRequestSession('PATCH');
  let warning = '';
  let savedOutside = true;
  if (row && key === 'productGroups') {
    const names = sectionNames(row.dictInfo?.refs?.productSections || []);
    const after = { ...row, ...body };
    if (catalogGroup(row, names.get(String(row.parentId))) && !catalogGroup(after, names.get(String(after.parentId)))) {
      warning = 'Группа появится во вкладке «Вне каталога». Её номер и существующие связи сохранятся.';
    }
  } else if (row && key === 'productSections' && catalogSection(row.name) && body.name && body.name !== row.name) {
    const { items } = await api('/dicts/productGroups', { signal: request.signal });
    const changed = items.filter(group => String(group.parentId) === String(id)
      && catalogGroup(group, row.name) && !catalogGroup(group, body.name));
    savedOutside = !catalogSection(body.name);
    if (savedOutside) warning = 'Раздел появится во вкладке «Вне каталога».';
    if (changed.length) warning = [warning, `Групп, которые перейдут во вкладку «Вне каталога»: ${changed.length}. Связи сохранятся.`].filter(Boolean).join(' ');
  }
  if (warning && !await confirmDlg(savedOutside ? 'Сохранить вне каталога?' : 'Изменить состав каталога?', warning, { okText: savedOutside ? 'Сохранить вне каталога' : 'Сохранить', signal: request.signal })) {
    throw Object.assign(new Error('Сохранение отменено.'), { sessionCancelled: true });
  }
  if ((current().params.d || 'categories') !== key) throw Object.assign(new Error('Справочник изменился.'), { sessionCancelled: true });
  request.check();
  const saved = await api(`/dicts/${key}/${id}`, { method: 'PATCH', signal: request.signal, body });
  lookups.reset?.();
  if (warning) toast(savedOutside ? 'Запись сохранена вне каталога' : 'Состав каталога изменён', {
    actions: [{ label: 'Открыть запись', run: () => go('dicts', { d: key, catalog: savedOutside ? 'outside' : 'canonical', of: 'dict', open: id }) }],
  });
  else if (saved?.moved > 0) toast('Название изменено везде');
  return saved;
}

/** Удаление строки справочника: свободное — с отменой; занятое — только переименовать. */
export async function removeDictItem({ dictKey, row, btn, reload }) {
  const fin = busyBtn(btn, null, { delay: 250 });
  let u;
  try { u = await api(`/dicts/${dictKey}/${row.id}/usage`); } catch (e) { fin(); toastError(e, 'Удалить'); return; }
  fin();
  if (!u.tracked || !u.busy) {
    if (!(await confirmDlg(`Удалить «${row.name}»?`, 'Значение пропадёт из списка. Вернуть можно сразу: кнопка «Отменить» после удаления.', { okText: 'Удалить', danger: true }))) return;
    try {
      await api(`/dicts/${dictKey}/${row.id}`, { method: 'DELETE' });
      lookups.reset?.();
      toast('Значение удалено', { undo: async () => { try { await api(`/dicts/${dictKey}/${row.id}/restore`, { method: 'POST' }); lookups.reset?.(); toast('Восстановлено'); await reload(); } catch (e) { toastError(e); } } });
      await reload();
    } catch (e) { toastError(e, 'Удалить'); }
    return;
  }
  const where = (u.sections || []).length ? u.sections.join(', ') : 'других разделах';
  const go = await confirmDlg(`«${row.name}» используется — удалить нельзя`, `Используется в: ${where}. Если название не подходит, переименуйте — оно изменится везде.`, { okText: 'Переименовать', cancelText: 'Закрыть' });
  if (go) patch({ of: 'dict', open: row.id, new: undefined });
}

/** «Найти в данных…»: кандидаты из заявок/склада/таблицы → добавить в справочник. */
export async function toggleDictCandidates({ cand, dictKey, reload, force }) {
  if (!cand.hidden && !force) { cand.hidden = true; return; }
  cand.hidden = false;
  cand.replaceChildren(h('p', { class: 'muted' }, 'Ищу в заявках, на складе и в Google-таблице…'));
  try {
    const r = await api(`/dicts/${dictKey}/candidates`);
    if (!r.items.length) {
      cand.replaceChildren(hintKit('Всё, что встречается в данных, уже есть в справочнике.'),
        button({ label: 'Закрыть', size: 'S', onClick: () => { cand.hidden = true; } }));
      return;
    }
    const boxes = r.items.map((c) => {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !c.similar;
      return { c, cb };
    });
    const go2 = button({ label: 'Добавить отмеченные', kind: 'primary', size: 'S' });
    go2.addEventListener('click', async () => {
      const names = boxes.filter((b) => b.cb.checked).map((b) => b.c.name);
      if (!names.length) { toast('Отметьте, что добавить', { error: true }); return; }
      go2.disabled = true; go2.textContent = 'Добавляю…';
      try {
        const res = await api(`/dicts/${dictKey}/import`, { method: 'POST', body: { names } });
        toast(`Добавлено: ${res.added}`); cand.hidden = true; lookups.reset?.(); await reload();
      } catch (e) { toastError(e); go2.disabled = false; go2.textContent = 'Добавить отмеченные'; }
    });
    cand.replaceChildren(
      section({ title: `Нашлось в данных, но нет в справочнике: ${r.items.length}`, open: true, body: [
        hintKit('Отмечено то, чего точно нет. «Похоже на …» — вероятно, то же самое другим написанием: такое лучше не добавлять, а потом объединить.'),
        ...boxes.map(({ c, cb }) => row({ lead: cb, title: c.name,
          meta: [c.uses ? `встречается ${qty(c.uses)} раз` : '', c.source].filter(Boolean).join(' · '),
          side: c.similar ? [badge(`похоже на «${c.similar.name}» ${Math.round(c.similar.score * 100)}%`, 'dim')] : null })),
        actions(go2, button({ label: 'Закрыть', size: 'S', onClick: () => { cand.hidden = true; } }))] }));
  } catch (e) { cand.replaceChildren(failBlock(e)); }
}
