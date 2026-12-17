import { api } from '../core/api.js';
import { catalogueStockQuery } from '../core/stock-list.js';
import { groupTypeOptions } from '../core/facets.js';
import { h } from '../core/dom.js';
import { plural } from '../core/format.js';
import { busyBlock, button, card, failBlock, hint, landing, stack, tileGrid, typeArt } from '../ui/kit/index.js';

/*
 * Плитки типов выбранной категории («Болт», «Гайка»…) для посадочной «Склада»: kit card S artCover в tileGrid, как категории; типы — по семействам («Болты», «Шайбы»…), одиночные типы — одной сеткой без подписи.
 * Плитки и таблица используют один серверный отбор. По клику передаём ключ типа, не подпись плитки.
 */
const nPos = (n) => `${n} ${plural(n, 'позиция', 'позиции', 'позиций')}`;
const art = (t, cat) => { const el = h('span'); el.innerHTML = typeArt(t, cat); return el; }; // предметная иллюстрация из набора приложения

/** typeTiles({ categoryId, categoryName, onPick(type) }) → { el, load } — el кладётся в тело раскрывающейся плитки, load() вызывают при раскрытии. */
export function typeTiles({ categoryId, categoryName, zoneId, onPick }) {
  const el = h('div', null, hint('Загружаю типы…'));
  async function load() {
    el.replaceChildren(busyBlock('типы'));
    try {
      const { catalogFacets } = await api('/stock/items', { query: {
        ...catalogueStockQuery(zoneId), categoryId, limit: 1, catalogFacets: '1', catalogGrouping: 'gallery',
      } });
      const groups = groupTypeOptions(catalogFacets.type);
      // C043: плитки типов в раскрытой категории — компактные (рисунок 28 px, название в одну строку): все типы видны без прокрутки
      const tile = (t) => card({ size: 'S', artCover: true, compact: true, art: art(t.label, categoryName), title: t.label, meta: nPos(t.count), onClick: () => onPick(t.id) });
      const shelves = []; let singles = []; // одиночные типы подряд — одной сеткой без подписи
      const flush = () => { if (singles.length) shelves.push(tileGrid({ compact: true }, ...singles.map(tile))); singles = []; };
      for (const g of groups) {
        if (g.types.length === 1) { singles.push(g.types[0]); continue; }
        flush(); shelves.push(landing({ head: `${g.label} · ${nPos(g.count)}`, body: tileGrid({ compact: true }, ...g.types.map(tile)) }));
      }
      flush();
      // нет типов (металл: трубы, профиль, лист выбирают по размеру, а не по типу) — не загадка «не определены», а сразу вся категория с выбором размера
      if (!groups.length) {
        el.replaceChildren(hint('Здесь выбор по размеру. Нажмите «Вся категория».'));
        // Пока ждали ответ, пользователь мог уйти на другой склад или свернуть категорию.
        if (el.isConnected && !el.closest('[hidden], [inert]')) onPick('');
        return;
      }
      el.replaceChildren(stack(...shelves));
    } catch (e) { el.replaceChildren(failBlock(e, load)); }
  }
  return { el, load };
}

/** Поля expand/onToggle для card S категории: раскрыли — плитки типов; «Вся категория →» и плитка типа вызывают onPick('' | тип). */
export function typeExpand({ categoryId, categoryName, zoneId, onPick }) {
  const tt = typeTiles({ categoryId, categoryName, zoneId, onPick });
  let loaded = false;
  return {
    expand: { title: 'Типы: ' + categoryName, action: button({ label: 'Вся категория →', kind: 'ghost', size: 'S', onClick: () => onPick('') }), body: tt.el },
    onToggle: (isOpen) => { if (isOpen && !loaded) { loaded = true; tt.load(); } },
  };
}
