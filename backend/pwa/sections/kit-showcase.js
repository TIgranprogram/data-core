import { h } from '../core/dom.js';
import { button, empty, hint, pad, searchBox, stack } from '../ui/kit/index.js';

export function exampleBlock(title, note, ...kids) {
  const name = title.replace(/\s*·\s*[\w.].*$/u, '')
    .replace(/\s*\([\w.][^)]*\)/gu, '').trim();
  return h('section', { class: 'panel', dataset: { kitExample: title } },
    pad(h('h2', null, name), note ? hint(note) : null, stack(...kids)));
}

export function demoSearch(signal, options) {
  const search = searchBox(options);
  signal.addEventListener('abort', () => search.destroy(), { once: true });
  return search.el;
}

export function showcase(signal, ...blocks) {
  const noResults = empty({ title: 'Эталоны не найдены', hint: 'Уточните название или технический термин.' });
  noResults.hidden = true;
  const index = blocks.map(block => [block, block.dataset.kitExample.toLocaleLowerCase('ru')]);
  const search = demoSearch(signal, { label: 'Поиск по эталонам', placeholder: 'Например, меню или searchBox', onSearch: text => {
    const query = text.toLocaleLowerCase('ru');
    for (const [block, key] of index) block.hidden = !key.includes(query);
    noResults.hidden = blocks.some(block => !block.hidden);
  } });
  return stack(pad(h('div', { class: 'page-head' }, h('h1', null, 'Эталоны'), search,
    button({ label: 'Сменить тему', kind: 'ghost', size: 'S', onClick: () => window.dcTheme?.cycle() }))), noResults, ...blocks);
}
