import { h } from '../../core/dom.js';
import { current, patch } from '../../core/router.js';
import { busyBlock, failBlock } from './busy.js';
import { tabs } from './tabs.js';

/**
 * Вкладки панели карточки (card.tabs, C052 T9): эталон tabs({ fill }) + ленивая панель .k-pane.
 * Вынесено из ui/kit/card.js, чтобы тот не рос сверх 400 строк. Зависимости замыкания openCard — аргументами.
 *  tabDefs: [{ key, label, count?, tone?, blocks: (row, ctx) => узлы }]; onOpenTab(fn) — отдать ctx.openTab наружу.
 */
const fromLink = new Set(); // ссылка ?tab=… открывает вкладку один раз на запись (дальше — выбор пользователя)
let railId = 0;

export function buildCardTabs({ tabDefs, section, row, actx, setPref, getPref, onOpenTab, rail = false }) {
  const secKey = section.id || section.title || 'card';
  const pane = h('div', { class: 'k-pane' });
  const items = tabDefs.map((t) => ({ key: t.key, label: t.label, count: t.count, tone: t.tone }));
  const valid = (k) => tabDefs.some((t) => t.key === k);
  let cur = null, revision = 0;
  const bar = tabs({ items, value: undefined, label: 'Разделы', fill: !rail, onChange: (k) => select(k) });
  const buttons = rail ? [...bar.el.querySelectorAll('[role=tab]')] : [];
  const productRail = rail && section.id === 'products';
  const prefKey = 'cardTab:' + secKey + (rail ? ':' + (row?.id || '') : '');
  if (rail) {
    const id = 'k-card-rail-' + ++railId;
    bar.el.classList.add('k-card-rail');
    bar.el.setAttribute('aria-orientation', 'vertical');
    pane.id = id;
    pane.setAttribute('role', 'tabpanel');
    pane.tabIndex = 0;
    buttons.forEach((b, i) => { b.id = `${id}-${i}`; b.setAttribute('aria-controls', id); });
    bar.el.addEventListener('keydown', (e) => {
      const pos = buttons.indexOf(e.target);
      if (pos < 0) return;
      const n = buttons.length;
      const next = { ArrowUp: (pos + n - 1) % n, ArrowDown: (pos + 1) % n, Home: 0, End: n - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault(); e.stopPropagation();
      buttons[next].click(); buttons[next].focus();
    });
  }
  async function select(k) {
    if (!valid(k)) k = tabDefs[0].key;
    const change = cur !== null && cur !== k;
    cur = k;
    const request = ++revision;
    setPref(prefKey, k);
    bar.set(k);
    if (rail) {
      buttons.forEach((b) => { b.tabIndex = b.dataset.key === String(k) ? 0 : -1; });
      pane.setAttribute('aria-labelledby', buttons[tabDefs.findIndex((t) => t.key === k)].id);
      if (change) { const scroller = pane.closest('.drawer-body'); if (scroller) scroller.scrollTop = 0; }
    }
    const fromPane = rail && pane.contains(document.activeElement);
    if (productRail && pane.isConnected) {
      const route = current();
      if ((route.params.of || route.section) === 'products' && route.params.open === String(row.id)) patch({ productTab: k });
    }
    pane.replaceChildren(busyBlock('раздел'));
    if (fromPane) pane.focus({ preventScroll: true });
    try {
      const nodes = await tabDefs.find((t) => t.key === k).blocks(row, actx());
      if (request === revision) pane.replaceChildren(...[].concat(nodes ?? []).filter(Boolean));
    } catch (e) {
      if (request === revision) pane.replaceChildren(failBlock(e, () => select(k), { text: 'Раздел не открылся' }));
    }
  }
  onOpenTab(select);
  const params = current().params;
  const want = productRail ? params.productTab || (current().section === 'products' ? params.tab : undefined) : params.tab;
  const linkKey = secKey + ':' + row?.id + ':' + want;
  const useLink = valid(want) && (productRail || !fromLink.has(linkKey));
  if (useLink && !productRail) fromLink.add(linkKey);
  const saved = getPref(prefKey);
  select(useLink ? want : valid(saved) ? saved : tabDefs[0].key);
  return h('div', { class: rail ? 'k-card-rail-layout' : null }, bar.el, pane);
}
