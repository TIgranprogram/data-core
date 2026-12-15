import { api, PREFIX, session } from '../../core/api.js';
import { mark } from './mark.js';
import { h } from '../../core/dom.js';
import { money, qty } from '../../core/format.js';
import { onChange, patch } from '../../core/router.js';
import { failBlock } from './busy.js';
import { paintOrder } from '../../core/order-color.js';
import { toastError } from './toast.js';
import { boardDrag } from './board-drag.js';
import { openPopMenu } from './pop-menu.js';
import { link, iconButton, button, actions } from './index.js';
import { getPref, setPref } from '../../core/prefs.js';
import { retryRateLimitedRead } from '../../core/rate-limit-retry.js';
import { selectionActions } from './selection-actions.js';

/**
 * Доска — колонки слева направо (по статусу). Один компонент на все разделы с доской.
 * board = {
 *   columns: [{ key, label, tone, query: { status: '…' } }],
 *   card(row) → { title, meta: [узлы/строки], side },
 *   move?(row, toKey) → Promise<boolean>   // перенос карточки в другую колонку (только для admin/manager)
 *   perColumn: 30,
 *   columns[]: { compact — тонкие карточки, per — порция, portion — «ещё N →» дописывает порцию на месте }
 *   canDrop?(row, toKey) → bool — можно ли бросить карточку на колонку (по умолчанию да, кроме своей колонки)
 *   externalDrop?(columnElement) → bool — принадлежит ли цель связанной доске; такой перенос обновляет данные через onChanged
 *   card(row, column) → ещё { body — свои узлы карточки вместо заголовка/мета, cls }; add(ключ колонки) + addLabel — «+ Добавить» в колонке;
 *   columns[].before — постоянный блок перед карточками в общей прокрутке колонки
 *   columns[].emptyText — строка или функция: что написать в пустой колонке (по умолчанию «Пусто»)
 *   tableMore?(column) → параметры адреса таблицы для «ещё списком»; tableMoreKeys — параметры, сбрасываемые при возвращении на доску
 *   headCount — сумма по колонкам уходит в onTotal (счётчик в шапке)
 *   columns[].hint — строка «что здесь делать» под названием; columns[].money — сумма колонки (resp.sum) для денежных ролей;
 *   columns[].multi = { label, run(rows) → число переведённых } — чекбоксы на карточках и полоса «Выбрано N · label»;
 *   columns[].multi = { actions, can?(row), hint?(rows) } — общие действия выбора, как у list.bulk.actions;
 *   group(row) → { key, label, sub?, date?, sortLast?, actions? } | null — позиции одной группы (счёт) собраны в карточку ▸/▾, как заказ на доске «Проектирование»; groupSum(row) — сумма группы
 *   groupActions?(rows) → [{ label, kind, title, run(rows) → true (доска перечитается) | иначе ничего }] — кнопки внизу карточки группы (клик не раскрывает группу); то же можно положить в group().actions

 * density?: 'normal'|'compact'|'pics' — плотность карточек доски (kit)
 *   cardMenu?(row, column) → [{ label, run(row) → false|… , danger?, sep? }] — кнопка «⋯» на карточке (общее меню действий); после run доска перечитывается
 *   group().render?(rows, column, changed) — готовая карточка группы; стандартные группы используют общий вид.
 *   groupOpen? — группы (group) раскрыты по умолчанию
 *   card(row, c) → ещё { orderKey — id заказа: карточка получает цвет и полосу заказа }
 *   card(row, c, { changed }) → ещё { foot — узел внизу карточки (чек-лист и кнопка; клики не открывают карточку) }
 * }
 * Перетаскивание — общее для всех досок, `ui/drag.js` (карточка едет за курсором, на месте пунктир, колонка-цель `.drop`;
 * мышь — после 6 px, палец — долгое нажатие 350 мс, Esc — отмена, в ту же колонку бросить нельзя).
 */
export function mountBoard(board, path, initialQuery, { onOpen, onChanged, onTotal, loadRows = api, groupPrefs = { get: getPref, set: setPref } }) {
  let query = initialQuery;
  let destroyed = false, navTimer = 0;
  const el = mark(h('div', { class: 'board' + (board.density === 'pics' ? ' board-pics' : '') + (board.cls ? ' ' + board.cls : '') }), 'board');
  const per = board.perColumn || 30;
  const canMove = !!board.move && (board.canMove ? board.canMove() : session.canEdit);
  const canSelect = c => !!c.multi && (c.multi.actions ? session.canEdit : canMove);
  // board.canDrop(row, toKey) — можно ли бросить эту карточку на колонку (доска «В работе»: колонки, которых нет в маршруте изделия, не принимают)

  const cols = board.columns.map((c) => {
    const n = h('span', { class: 'n' }, '…');
    const sum = h('span', { class: 'col-sum num', hidden: true });
    const placeholder = h('div', { class: 'skel', style: { margin: '8px 4px' } });
    const body = h('div', { class: c.before ? 'col-rows' : 'col-body' }, placeholder);
    const scrollBody = c.before ? h('div', { class: 'col-body' }, c.before, body) : body;
    const tog = board.group ? iconButton({ icon: '⇕', size: 'S', label: 'Раскрыть все группы', cls: 'col-fold', onClick: (e) => { e?.stopPropagation?.(); foldAll(me); } }) : null;
    if (tog) tog.hidden = true;
    const all = canSelect(c) ? link({ cls: 'col-all', title: 'Отметить все карточки колонки', onClick: () => pickAll(me), label: 'Выбрать все' }) : null;
    const col = h('section', { class: 'col tone-' + (c.tone || 'dim'), 'aria-label': c.label, dataset: { key: c.key } },
      h('div', { class: 'col-head' }, h('span', { class: 'dot' }), h('span', null, c.label), n, sum, tog),
      all ? h('div', { class: 'col-tools' }, all) : null,
      c.hint ? h('div', { class: 'col-hint' }, c.hint) : null, scrollBody);
    el.append(col);
    const me = { c, n, sum, body, scrollBody, col, page: 1, shown: 0, more: null, addLink: null, rows: [], all, tog, gpaints: [] };
    return me;
  });
  /** «Выбрать все» в шапке колонки: отметить (или снять, если все уже отмечены) показанные карточки. */
  function pickAll(col) {
    if (selection.busy) return;
    const rows = selectable(col);
    const every = rows.length && rows.every((r) => sel.has(r.id));
    rows.forEach((r) => { if (every) sel.delete(r.id); else sel.set(r.id, r); });
    paintBar();
  }
  const selectable = col => col.rows.filter(r => !col.c.multi?.can || col.c.multi.can(r));
  function syncChecks() {
    for (const col of cols.filter(c => c.all)) {
      const rows = selectable(col);
      col.all.textContent = rows.length && rows.every(r => sel.has(r.id)) ? 'Снять все' : 'Выбрать все';
      col.all.disabled = selection.busy || !rows.length;
      for (const cb of col.body.querySelectorAll('.t-pick input')) {
        cb.checked = sel.has(cb.dataset.id);
        cb.disabled = selection.busy;
        cb.closest('.tcard')?.classList.toggle('selected', cb.checked);
      }
    }
  }

  // ---------- Выбор нескольких карточек (columns[].multi) ----------
  const sel = new Map();
  const config = () => cols.find(x => x.c.multi)?.c.multi;
  const selection = selectionActions({ config, selected: sel, repaint: paintBar, refresh: () => load(undefined, true),
    clear: () => { sel.clear(); paintBar(); }, active: () => !destroyed });
  let bar = null;
  const dropBar = () => { bar?.remove(); bar = null; document.body.classList.remove('has-board-bar'); };
  const unsub = onChange(() => { clearTimeout(navTimer); navTimer = setTimeout(() => { if (!el.isConnected) destroy(); }, 60); });
  function paintBar() {
    const mc = config();
    syncChecks();
    if (!mc || !sel.size) { dropBar(); return; }
    if (!bar) { bar = h('div', { class: 'board-bar', role: 'toolbar', 'aria-label': 'Выбранные заявки' }); document.body.append(bar); document.body.classList.add('has-board-bar'); }
    if (mc.actions) { bar.replaceChildren(...selection.buttons([...sel.values()])); return; }
    const go = h('button', { class: 'btn btn-primary', type: 'button', onclick: async () => {
      go.disabled = true; go.classList.add('is-busy');
      try { const n = await mc.run([...sel.values()]); sel.clear(); dropBar(); if (n) onChanged(); else load(); }
      catch (ex) { toastError(ex); go.disabled = false; go.classList.remove('is-busy'); }
    } }, mc.label);
    bar.replaceChildren(h('b', null, `Выбрано ${sel.size}`), go, h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { sel.clear(); paintBar(); } }, 'Снять'));
  }

  // ---------- Перетаскивание: общее для всех досок, ui/drag.js ----------
  const drag = boardDrag(board, el, canMove, dropTo);
  function dropTo(card, row, target) {
    const to = target.dataset.key;
    // Карточка «приземляется» в колонку сразу; если перенос не состоялся — список перечитается
    if (el.contains(target)) {
      cols.find((x) => x.c.key === to)?.body.prepend(card);
      card.classList.add('landed');
    }
    Promise.resolve(board.move(row, to)).then((ok) => { if (ok) onChanged(); else load(); }).catch((ex) => { toastError(ex); load(); });
  }
  // только последний ответ (ПО.2): быстрый поиск-стирание — старый медленный ответ не затирает новый
  // раскрыта ли группа: ключ prefs = «колонка:группа», чтобы ⇕ в одной колонке не закрывал другие
  const prefKey = ('bgrp:' + (board.prefKey || board.cls || path)).replace(/[^A-Za-z0-9_:-]/g, '_').slice(0, 80);
  let gstate = {};
  try { gstate = JSON.parse(groupPrefs.get(prefKey) || '{}') || {}; } catch { gstate = {}; }
  const gid = (colKey, k) => `${colKey}:${k}`;
  const isOpen = (colKey, k) => {
    const id = gid(colKey, k);
    return id in gstate ? !!gstate[id] : typeof board.groupOpen === 'function' ? board.groupOpen(colKey, k) : !!board.groupOpen;
  };
  const setOpen = (colKey, k, on) => {
    gstate[gid(colKey, k)] = on ? 1 : 0;
    try { const ks = Object.keys(gstate); if (ks.length > 200) delete gstate[ks[0]]; groupPrefs.set(prefKey, JSON.stringify(gstate)); } catch { /* не запомнили */ }
  };
  /** Шапка колонки: «Раскрыть все / Свернуть все» — только группы этой колонки. */
  function foldAll(col) {
    const keys = col.gkeys || [];
    if (!keys.length) return;
    const ck = col.c.key;
    const on = !keys.every((k) => isOpen(ck, k));
    keys.forEach((k) => setOpen(ck, k, on));
    (col.gpaints || []).forEach((f) => f());
    syncTog(col);
  }
  function syncTog(col) {
    if (!col.tog) return;
    col.tog.hidden = !col.gkeys?.length;
    const ck = col.c.key;
    const all = col.gkeys?.length && col.gkeys.every((k) => isOpen(ck, k));
    col.tog.title = col.tog.ariaLabel = all ? 'Свернуть все группы' : 'Раскрыть все группы';
    col.tog.setAttribute('aria-label', col.tog.title);
  }
  let seq = 0;
  const fetchCol = async (c, page, my, signal = cols.find(col => col.c === c)?.pending?.signal) => {
    const q = { query: { ...query, ...c.query, page, limit: c.per || per }, fresh: c.freshRead };
    const col = cols.find(x => x.c === c);
    const run = () => loadRows(path, q).then((r) => (board.map && r?.items ? { ...r, items: r.items.map(board.map) } : r));
    let waiting;
    try {
      return await retryRateLimitedRead(run, { signal, current: () => !destroyed && my === seq, onWait: () => {
        waiting = col.waiting = h('div', { class: 'col-more', role: 'status' }, 'Сервер просит подождать. Загрузка повторится автоматически.');
        if (!col.rows.length) col.body.replaceChildren();
        col.col.insertBefore(waiting, col.scrollBody);
      } });
    } finally { waiting?.remove(); if (col.waiting === waiting) col.waiting = null; }
  };
  function cardEl(row, c) {
    const v = board.card(row, c, { changed: onChanged });
    const multi = canSelect(c) && (!c.multi.can || c.multi.can(row));
    const items = board.cardMenu?.(row, c);
    const menu = items?.some(item => item && !item.sep) ? menuBtn(items, row) : null;
    const extra = v.headActions?.filter(Boolean) || [];
    const tools = multi || menu || extra.length ? quiet(h('div', { class: 't-card-tools' },
      ...extra, multi ? pickEl(row) : null, menu)) : null;
    const card = h('article', { class: 'tcard' + (canMove ? ' movable' : '') + (c.compact || board.density === 'compact' ? ' compact' : '') + (v.cls ? ' ' + v.cls : ''), tabindex: '0', role: 'group', 'aria-label': 'Открыть: ' + (v.title || ''), // group, не button: внутри «⋯» и галочка (axe nested-interactive, обход 15.11)
      onclick: () => onOpen(row), onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen(row); } } },
    tools,
    ...(v.body ? [].concat(v.body) : [
      v.pic ? h('img', { class: 't-pic', src: PREFIX + (v.pic.thumb || v.pic.url), alt: '', loading: 'lazy', decoding: 'async', draggable: 'false', onerror: (e) => e.target.remove() }) : null,
      h('div', { class: 't-title', title: v.title }, v.title),
      h('div', { class: 't-meta' }, v.meta, v.side ? h('span', { class: 'num' }, v.side) : null)]),
    v.foot ? quiet(v.foot) : null);
    if (multi && sel.has(row.id)) card.classList.add('selected');
    if (v.orderKey) { paintOrder(card, v.orderKey); card.classList.add('t-grouped'); } // цветная полоса заказа (карточка → {orderKey})
    drag.row(card, row, c.key);
    return card;
  }
  /**
   * board.group(row) → { key, label, sub? } | null — карточки одной группы рядом под заголовком, свой цвет (как заказы на доске
   * «Проектирование», core/order-color.js). Порядок групп — по первой карточке; без группы — внизу, без заголовка.
   */
  function groupEls(rows, c, col) {
    col.gkeys = []; col.gpaints = [];
    const by = new Map();
    for (const row of rows) { const g = board.group(row); const k = g?.key || ''; if (!by.has(k)) by.set(k, { g, rows: [] }); by.get(k).rows.push(row); }
    const groupOrder = ([key, { g }]) => (key ? Number(!!g.sortLast) : 2);
    const list = [...by.entries()].sort((a, b) => groupOrder(a) - groupOrder(b));
    return list.flatMap(([k, { g, rows: rs }]) => {
      if (g?.render) return [g.render(rs, c, onChanged, rows)];
      // одна позиция — обычная карточка с цветной полосой счёта; внутри карточки счёта полосы нет (цвет уже у счёта)
      if (!k || (rs.length < 2 && !g?.open && !g?.alwaysGroup)) return rs.map((row) => { const el = cardEl(row, c); if (k) { paintOrder(el, k); el.classList.add('t-grouped'); } return el; });
      col.gkeys.push(k);
      return [groupCard(k, g, rs, () => rs.map((row) => cardEl(row, c)), col)];
    });
  }
  /** Карточка группы (счёт): клик по корпусу ▸/▾ раскрывает позиции; № счёта — отдельный чип (открыть счёт), не ссылка в тексте. */
  function groupCard(k, g, rs, cards, col) {
    const ck = col.c.key;
    let sum = rs.reduce((a, r) => a + (Number(board.groupSum?.(r)) || 0), 0);
    if (!sum) sum = Math.max(0, ...rs.map((r) => Number(board.groupTotal?.(r)) || 0));
    const body = h('div', { class: 'db-lines b-glines' });
    const acts = (g.actions || board.groupActions?.(rs) || []).filter(Boolean);
    const groupButton = action => {
      const onClick = async () => {
        trigger.disabled = true; trigger.classList.add('is-busy');
        try { if ((await action.run(rs)) === true) onChanged(); } catch (error) { toastError(error); }
        finally { trigger.disabled = false; trigger.classList.remove('is-busy'); }
      };
      const options = { label: action.label, size: 'S', title: action.title, onClick };
      const trigger = action.icon ? iconButton({ ...options, icon: action.icon }) : button({ ...options, kind: action.kind || 'secondary' });
      return trigger;
    };
    const iconActions = acts.filter(action => action.icon).map(action => quiet(groupButton(action)));
    const textActions = acts.filter(action => !action.icon).map(groupButton);
    // ▸/▾ — настоящая кнопка: карточка не role=button, иначе кнопки внутри — «вложенные» (axe nested-interactive, обход 15.11)
    const chev = h('button', { type: 'button', class: 'db-chev' }, '▸');
    const invChip = g.open
      ? quiet(typeof g.open === 'object' && g.open.href
        ? h('a', { class: 'btn btn-ghost btn-sm db-inv-chip', href: g.open.href, title: 'Открыть заказ' }, g.label)
        : h('button', { type: 'button', class: 'btn btn-ghost btn-sm db-inv-chip', title: 'Открыть', onclick: () => g.open() }, g.label))
      : h('span', { class: 'db-inv-chip is-static' }, g.label);
    const card = paintOrder(h('article', {
      class: 'db-order k-gfold k-hover',
      'data-group-key': k,
      onclick: (e) => { if (!body.contains(e.target)) toggle(); },
    },
      h('div', { class: 'db-oh' },
        h('div', { class: 'db-oh-main' }, invChip),
        ...iconActions, chev),
      g.sub || g.date ? h('div', { class: 'db-gsub' }, g.sub ? h('span', { class: 'db-cust' }, g.sub) : null, g.date ? h('span', { class: 'db-cust' }, g.date) : null) : null,
      h('div', { class: 'db-ocnt' },
        h('span', { class: 'db-cnt' }, 'позиций ' + rs.length),
        sum && session.canMoney ? h('span', { class: 'db-gsum num' }, money(sum)) : null),
      textActions.length ? quiet(actions(...textActions)) : null,
      g.details || null,
      body), k);
    const paint = () => {
      const open = isOpen(ck, k);
      card.classList.toggle('open', open);
      chev.setAttribute('aria-expanded', String(open));
      chev.setAttribute('aria-label', `${open ? 'Скрыть' : 'Показать'} позиции: ${g.label}`);
      chev.textContent = open ? '▾' : '▸';
      body.hidden = !open;
      body.replaceChildren(...(open ? cards() : []));
    };
    const toggle = () => { setOpen(ck, k, !isOpen(ck, k)); paint(); syncTog(col); };
    col.gpaints.push(paint);
    paint();
    drag.group(card, rs, ck);
    return card;
  }
  /** Кнопка «⋯» на карточке: общее всплывающее меню (ui/pop-menu.js). Клики по ней не открывают карточку и не начинают перетаскивание. */
  function menuBtn(items, row) {
    const b = h('button', { type: 'button', class: 'btn btn-ghost btn-icon k-menu-btn', 'aria-haspopup': 'menu', 'aria-label': 'Действия', title: 'Действия' }, '⋯');
    b.addEventListener('click', () => {
      const groups = []; let cur = [];
      const flush = () => { if (cur.length) groups.push({ sep: groups.length > 0, items: cur }); cur = []; };
      for (const it of items.filter(Boolean)) {
        if (it.sep) { flush(); continue; }
        cur.push({ label: it.label, danger: it.danger, onSelect: () => Promise.resolve(it.run(row)).then((ok) => { if (ok !== false) onChanged(); }).catch((ex) => toastError(ex)) });
      }
      flush();
      openPopMenu({ anchor: b, groups, side: 'down' });
    });
    return quiet(b);
  }
  /** Блок внутри карточки со своими кнопками: нажатие не открывает карточку и не начинает перетаскивание. */
  function quiet(node) {
    for (const t of ['pointerdown', 'click', 'keydown']) node.addEventListener(t, (e) => e.stopPropagation());
    return node;
  }
  function pickEl(row) {
    const cb = h('input', { type: 'checkbox', 'aria-label': 'Выбрать заявку', dataset: { id: row.id }, checked: sel.has(row.id), disabled: selection.busy });
    cb.addEventListener('change', () => { if (cb.checked) sel.set(row.id, row); else sel.delete(row.id); cb.closest('.tcard')?.classList.toggle('selected', cb.checked); paintBar(); });
    return quiet(h('label', { class: 't-pick', title: 'Выбрать' }, cb));
  }
  /** Карточки колонки; append — порция «ещё N →» дописывается в конец (c.portion), иначе колонка перерисовывается. */
  function paint(col, r, append, my) {
    const { c, body } = col;
    col.more?.remove(); col.addLink?.remove();
    col.shown = (append ? col.shown : 0) + r.items.length;
    col.rows = append ? [...col.rows, ...r.items] : [...r.items];
    if (col.all) {
      const eligible = selectable(col);
      for (const row of eligible) if (sel.has(row.id)) sel.set(row.id, row);
      col.all.textContent = eligible.length && eligible.every(row => sel.has(row.id)) ? 'Снять все' : 'Выбрать все';
      col.all.disabled = selection.busy || !eligible.length;
    }
    if (board.group && col.rows.length) { body.replaceChildren(...groupEls(col.rows, c, col)); syncTog(col); } // группы (счёт) — колонка целиком, порция встаёт в свою группу
    else {
      const cards = r.items.map((row) => cardEl(row, c));
      if (!append) body.replaceChildren(...(cards.length ? cards : [h('div', { class: 'col-more muted' }, typeof c.emptyText === 'function' ? c.emptyText() : c.emptyText || 'Пусто')]));
      else body.append(...cards);
    }
    const rest = r.total - col.shown;
    col.more = null;
    if (rest > 0) {
      // c.portion — «ещё N →» дописывает порцию на месте; иначе остальное — существующим списком; группировка определяется разделом
      col.more = c.portion
        ? link({ cls: 'col-more', label: `ещё ${qty(Math.min(rest, c.per || per))} из ${qty(rest)} →`, onClick: async (e) => {
          const btn = e.currentTarget; btn.disabled = true;
          try { const next = await fetchCol(c, ++col.page, my); paint(col, next, true, my); } catch (ex) { if (destroyed || my !== seq || ex.name === 'AbortError') return; col.page--; btn.disabled = false; toastError(ex); }
        } })
        : link({ cls: 'col-more', onClick: () => patch({ view: 'table', page: undefined, ...(board.tableMore?.(c) ?? (c.query.status ? { status: c.query.status } : {})) }), label: `ещё ${qty(rest)} — списком →` });
      body.append(col.more);
    }
    // тихая ссылка «+ Добавить задачу» внизу колонки (board.add(ключ колонки))
    col.addLink = board.add && session.canEdit ? link({ cls: 'col-add', onClick: () => board.add(c.key), label: board.addLabel || '+ Добавить' }) : null;
    if (col.addLink) body.append(col.addLink);
  }
  let loadedAt = 0;
  /** Точечное обновление после записи одной записи: только колонка, где карточка была, и колонка, куда она попала (board.colOf(row)). Иначе — всё. */
  function reloadFor(row) {
    if (Date.now() - loadedAt < 1000) return Promise.resolve(); // доска только что перезагружена (перенос карточки)
    const to = row && board.colOf ? board.colOf(row) : null;
    const from = row ? cols.find((x) => x.rows.some((q) => q.id === row.id)) : null;
    if (!from) return reload(); // записи нет на экране — не угадываем, обновляем всё
    const list = cols.filter((x) => x === from || x.c.key === to);
    return load(list, !!config()?.actions);
  }
  const reload = () => load(undefined, cols.some(col => col.c.multi?.actions));
  async function load(only, keepSelection = false) {
    if (destroyed) return;
    if (!only) seq++;
    const my = seq;
    loadedAt = Date.now();
    if (!only && !keepSelection) { sel.clear(); dropBar(); }
    el.classList.add('loading');
    await Promise.all((only || cols).map(async (col) => {
      const { c, n, body } = col;
      col.pending?.abort();
      const pending = new AbortController(); col.pending = pending; col.loading = true;
      col.failure?.remove(); col.failure = null;
      col.waiting?.remove(); col.waiting = null;
      const current = () => !destroyed && my === seq && !pending.signal.aborted;
      try {
        const previous = keepSelection && c.multi?.actions ? col.rows : [];
        const depth = previous.length && c.portion ? col.page : 1;
        let page = 1;
        const r = await fetchCol(c, 1, my, pending.signal);
        while (current() && page < depth && r.items.length < r.total) {
          const next = await fetchCol(c, ++page, my, pending.signal);
          r.items = r.items.concat(next.items);
          r.total = next.total;
        }
        if (!current()) return;
        col.page = page;
        if (previous.length) {
          const eligible = new Set(r.items.filter(row => !c.multi.can || c.multi.can(row)).map(row => row.id));
          for (const row of previous) if (!eligible.has(row.id)) sel.delete(row.id);
        }
        n.textContent = qty(r.total); col.total = r.total;
        if (c.money && session.canMoney && r.sum != null) { col.sum.textContent = money(r.sum); col.sum.hidden = false; } else col.sum.hidden = true;
        paint(col, r, false, my);
      } catch (e) {
        if (!current()) return;
        n.textContent = '—';
        col.total = null;
        col.failure = failBlock(e, () => load([col], keepSelection), { cls: 'col-more' });
        if (!col.rows.length) body.replaceChildren();
        col.col.insertBefore(col.failure, col.scrollBody);
      } finally {
        if (col.pending === pending) col.loading = false;
      }
    }));
    if (!destroyed && my === seq) {
      el.classList.toggle('loading', cols.some(col => col.loading));
      if (keepSelection) paintBar();
      if (board.headCount && cols.every(col => col.total != null)) onTotal?.(cols.reduce((sum, col) => sum + col.total, 0));
    }
  }
  function destroy() {
    if (destroyed) return;
    destroyed = true; seq++;
    cols.forEach(col => { col.pending?.abort(); col.waiting?.remove(); col.failure?.remove(); });
    clearTimeout(navTimer); unsub(); dropBar();
  }
  load();
  return { el, reload, reloadFor, setQuery: (q) => { query = q; load(); }, destroy };
}
