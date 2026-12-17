import { api, canEditSection, captureRequestSession, PREFIX, session } from '../../core/api.js';
import { reportError } from '../../core/errors.js';
import { mark } from './mark.js';
import { cardParent, registerCardParent } from './card-parent.js';
import { h } from '../../core/dom.js';
import { readonlyGroups } from './readonly.js';
import { go } from '../../core/router.js';
import { dateTime } from '../../core/format.js';
import { actionLabel, cardHistoryActions, changeList, usefulEntry } from '../history.js';
import { confirmDlg } from './dialog.js';
import { withConfirm } from '../confirm-password.js';
import { buildForm, formSaveControl } from './form.js';
import { cardPhotos } from './card-gallery.js';
import { toast, toastError } from './toast.js';
import formErrors from './form-errors.js';
import { busyBlock, busyBtn, failBlock } from './busy.js';
import { buildCardTabs } from './card-tabs.js';
import { fillCardMenu } from './card-menu.js';
import { makeResizable } from '../resizer.js';
import { DOCK_MIN, getPref, setPref } from '../../core/prefs.js';
import { isSolo, popout, returnToPanel, setPopout, soloGeometry } from '../../core/popout.js'; // панель в отдельном окне (2026-11-10)
/**
 * Карточка записи: просмотр / правка / создание (CANON §2).
 * section: title, entityType, noun, get(id), popout:false (только панель); card: heading, view, subheading/stats/actions/extra/parent/startEdit/noHistory.
 * card.historyRestore: fields — разрешённые текстовые поля, update(id, {field, expected, value}) — условная запись одного поля.
 * Изображения: card.gallery(row), photoAdd/Remove(row, photoId); форма: fields/build, toBody, create/update, initial.
 * section.remove: run/restore/text/blocked; duplicate(row) возвращает начальные значения копии.
 * ctx.close() закрывает панель; ctx.changed() обновляет список; load(id) показывает соседнюю запись.
 * На широком экране (≥ DOCK_MIN) панель пристыкована без затемнения; список остаётся кликабельным.
 * Зоны: card.zones или data-zone (main/side/wide), DESIGN §4; раскладка выбирается в меню «⋯» (prefs panelLayout).
 */
export const LAYOUTS = [['one', 'Одна колонка'], ['two', 'Две колонки'], ['wide', 'Две колонки и широкий блок снизу']];
const layoutNow = () => { const v = getPref('panelLayout'); return LAYOUTS.some(([k]) => k === v) ? v : 'one'; };
const docked = () => window.innerWidth >= DOCK_MIN;
/** Заголовок панели: строка, узел или массив (с null) → список без пустых мест; узел никогда не склеивается в строку. */
const parts = (x) => [].concat(x ?? []).filter((n) => n !== null && n !== undefined && n !== false && n !== '');
let cardTitleSequence = 0;
export function openCard(section, { id, mode = 'view', initial, fill, parent, host, resizable = true }, ctx) {
  let row = null, form = null;
  let saving = false, building = false, disposed = false;
  const inlineEdits = new WeakMap(); // счётчик редакторов для конкретной кнопки текущего просмотра
  let openTab = null, railSelection = null; // вкладки: боковой выбор сохраняется при перерисовке той же записи
  let refreshHistory = null;
  let historyRequest = 0;
  const titleId = 'card-title-' + ++cardTitleSequence;
  const titleEl = h('h2', { id: titleId });
  // тип записи над заголовком: в панели открываются и изделие, и задача, и заказ — по названию их не различить
  const kindOf = (r) => (typeof section.kind === 'function' ? section.kind(r) : section.kind) || ''; // kind — строка или (row) → строка (позиция / предложение)
  const kindEl = h('div', { class: 'drawer-kind', hidden: !kindOf(null) }, kindOf(null));
  const subEl = h('div', { class: 'muted small' });
  const hstEl = h('div', { class: 'k-head-slot' }); // card.headStats(row): значки справа от заголовка
  const stripEl = h('div', { class: 'k-head-strip' }); // card.headStrip(row): полоса под заголовком на всю ширину
  const upEl = h('button', { class: 'btn btn-sm drawer-up', type: 'button', hidden: true }); // ТИ-2: явный возврат «← Заказ №…»
  const menuBox = h('div', { class: 'rel' });
  let closeMenu;
  const clearMenu = () => { closeMenu?.(); closeMenu = null; menuBox.replaceChildren(); };
  const solo = isSolo() && !parent && !host; const sid = section.id || ''; // в отдельном окне: панель на всё окно, ✕ закрывает окно
  const popBtn = parent || !sid || mode !== 'view' ? null : solo
    ? section.popout === false
      ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: reopenInPanel }, 'Открыть в панели')
      : h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: 'Следующие карточки будут открываться справа в основном окне', onclick: () => { setPopout(sid, false); window.close(); } }, 'Открывать в панели')
    : section.popout === false ? null
      : h('button', { class: 'btn btn-ghost btn-icon', type: 'button', title: 'Открыть в отдельном окне — его можно перенести на другой монитор; следующие карточки тоже откроются там', 'aria-label': 'В отдельном окне', onclick: () => { if (popout(sid)) tryClose(); else toast('Браузер не дал открыть окно — разрешите всплывающие окна для сайта', { error: true }); } }, '↗');
  const body = h('div', { class: 'drawer-body' });
  const foot = h('div', { class: 'drawer-foot' });
  const drawer = mark(h('aside', { class: host ? 'drawer k-embedded-card' : 'drawer', role: host ? 'region' : 'dialog', 'aria-modal': host ? null : 'true', 'aria-labelledby': titleId },
    h('div', { class: 'drawer-head' }, h('div', { class: 't' }, upEl, kindEl, h('div', { class: 'k-head-row' }, titleEl, hstEl), subEl, stripEl), menuBox, popBtn,
      host ? null : h('button', { class: 'btn btn-ghost btn-icon k-close', type: 'button', title: solo ? 'Закрыть окно' : 'Закрыть панель', 'aria-label': 'Закрыть', onclick: () => tryClose() }, '✕')),
    body, foot), 'drawer');
  if (!host && resizable) makeResizable(drawer, { prefKey: 'detailW', edge: 'left', label: 'Ширина правой панели' }); // ШП
  const back = h('div', { class: 'drawer-back', onclick: () => tryClose() });
  const onKey = (e) => { if (!e.defaultPrevented && !host && !drawer.inert && e.key === 'Escape' && !solo && !document.querySelector('.modal-back')) tryClose(); };
  if (solo) { drawer.classList.add('solo'); back.hidden = true; soloGeometry(); }
  const applyDock = () => { if (host || drawer.inert) return; const d = docked(); drawer.classList.toggle('docked', d); back.hidden = d; drawer.setAttribute('aria-modal', d ? 'false' : 'true'); document.body.classList.toggle('detail-open', d); };
  document.addEventListener('keydown', onKey);
  window.addEventListener('resize', applyDock);
  if (host) { back.hidden = true; host.append(drawer); } else document.body.append(back, drawer);
  applyDock();
  function destroy() { if (disposed) return; disposed = true; clearMenu(); document.removeEventListener('keydown', onKey); window.removeEventListener('resize', applyDock); if (!host) document.body.classList.remove('detail-open'); back.remove(); drawer.remove(); cardParent(drawer)?.destroy(); }
  async function canLeave() {
    if (saving || building || form?.busy?.() || (cardParent(drawer)?.child && !(await cardParent(drawer).child.canLeave()))) return false;
    return formErrors.confirmClosingForm(form);
  }
  async function tryClose() {
    const closingId = id;
    if (!(await canLeave()) || disposed || id !== closingId) return;
    destroy(); ctx.close();
    if (solo && !parent) window.close();
  }
  function reopenInPanel() {
    if (saving || building || form?.busy?.() || form?.dirty() || cardParent(drawer)?.child) {
      toast('Завершите редактирование: сохраните или отмените изменения, затем откройте запись в панели.');
      return;
    }
    returnToPanel(sid);
  }
  async function showView(fresh, { openHistory = false } = {}) {
    // панель-форма без карточки просмотра (состав, «изменить выбранные», бронь…): после «Сохранить»/«Отмена» — закрыть
    if (typeof section.card?.view !== 'function') { destroy(); ctx.close(); return; }
    form = null;
    clearMenu();
    foot.replaceChildren();
    if (!fresh && !row) { body.replaceChildren(h('div', { class: 'skel', style: { width: '60%' } }), h('p', { class: 'muted' }, 'Загрузка…')); }
    if (!fresh && row) drawer.classList.add('loading'); // соседняя запись: старое содержимое видно, пока грузится новое
    try { row = fresh || (await section.get(id)); }
    catch (e) { drawer.classList.remove('loading'); body.replaceChildren(failBlock(e, () => showView(), { text: 'Запись не открылась' })); titleEl.textContent = section.title; return; }
    drawer.classList.remove('loading');
    titleEl.replaceChildren(...parts(section.card.heading(row)));
    kindEl.textContent = kindOf(row); kindEl.hidden = !kindEl.textContent;
    subEl.replaceChildren(...parts(section.card.subheading ? section.card.subheading(row) : ''));
    hstEl.replaceChildren(...[section.card.headStats?.(row)].filter(Boolean)); hstEl.hidden = !hstEl.firstChild;
    const up = section.card.parent?.(row);
    upEl.hidden = !up;
    if (up) { upEl.textContent = '← ' + up.label; upEl.title = 'Вернуться: ' + up.label; upEl.onclick = () => up.run(); }
    const content = []; // [блок, зона по умолчанию]
    const zones = section.card.zones || {};
    const put = (el, def) => { if (el) content.push([el, el.dataset?.zone || zones[def] || (def === 'photo' ? 'side' : def === 'history' ? 'wide' : 'main')]); };
    const rare = [];
    const photoInTabs = section.card.photoInTabs;
    const photoInOverview = section.card.photoInOverview;
    const photoRow = row;
    const makePhotos = () => cardPhotos(section.card, photoRow, { canEdit: canEditSection(section),
      onChange: (saved) => { if (!disposed && row.id === photoRow.id) actx().setRow(saved); } });
    if (section.card.top) put(section.card.top(row, actx(), photoInOverview ? makePhotos : undefined), 'top');
    if (!photoInTabs && !photoInOverview && (section.card.gallery || section.card.photoAdd)) {
      const media = makePhotos();
      if (media.gallery || media.drop) put(h('div', { 'data-zone': zones.photo || 'side' }, media.gallery, media.drop, media.remove), 'photo');
    }
    if (section.card.stats) put(h('div', { class: 'stats' }, section.card.stats(row).map(([l, v]) => h('div', { class: 'stat' }, h('b', { class: 'num' }, v), h('span', null, l)))), 'stats');
    let headActs = null;
    if (canEditSection(section) && section.card.actions) {
      // «Изменить» — одна, внизу панели (пользователь 2026-10-28: две кнопки — дубль); editTop больше не дублирует её сверху
      const acts = section.card.actions(row, actx()).filter(Boolean);
      if (acts.length) {
        // a.more — редкое действие уходит в единственное «⋯» шапки панели
        const mk = (a, cls) => h('button', { class: cls || 'btn' + (a.primary ? ' btn-primary' : ''), type: 'button', disabled: !!a.disabled, title: a.title || undefined, onclick: (e) => runAction(a, e.currentTarget) }, a.label);
        rare.push(...acts.filter((a) => a.more));
        const kids = acts.filter((a) => !a.more).map((a) => mk(a));
        // actionsInHead — кнопки в шапке справа под заголовком (заказ, 2026-11-08): блоку сведений — вся ширина
        if (kids.length && section.card.actionsInHead) headActs = h('div', { class: 'actions k-head-actions' }, kids);
        else if (kids.length) put(h('div', { class: 'actions' }, kids), 'actions');
      }
    }
    stripEl.replaceChildren(...[section.card.headStrip?.(row, actx()), headActs].filter(Boolean)); stripEl.hidden = !stripEl.firstChild;
    // Группы полей — по одной карточке в потоке (змейка на широкой панели), не одним столбом слева.
    const fieldEl = readonlyGroups(section.card.view(row, actx()) || []);
    if (fieldEl?.classList?.contains('k-readonly-groups')) [...fieldEl.children].forEach((g) => put(g, 'fields'));
    else put(fieldEl, 'fields');
    if (section.card.extra) put(section.card.extra(row, actx()), 'extra');
    // T9 (C052): card.tabs — вкладки панели. Аддитивно: только если раздел задал section.card.tabs; сведения (view) и кнопки — над вкладками.
    const tabDefs = section.card.tabs ? (section.card.tabs(row, actx(), photoInTabs ? makePhotos : undefined) || []).filter((t) => !t.when || t.when(row)) : [];
    const hasTabs = tabDefs.length > 0;
    openTab = null;
    drawer.querySelector(':scope > [role=tablist]')?.remove(); // прежняя полоса вкладок (перезагрузка записи)
    if (hasTabs) {
      const rail = section.card.tabRail;
      const recordId = row.id;
      const tb = buildCardTabs({ tabDefs, section, row, actx, rail, onOpenTab: (fn) => { openTab = fn; },
        setPref: rail ? (_key, tab) => { railSelection = { recordId, tab }; } : setPref,
        getPref: rail ? () => railSelection?.recordId === recordId ? railSelection.tab : undefined : getPref });
      put(tb, 'main');
      // вкладки — вплотную под шапкой, вне прокрутки: не уезжают и не дрожат (владелец 15.11)
      // только если над вкладками в карточке ничего нет (заказ): иначе «Что дальше» изделия уехало бы под вкладки
      const bar = rail ? null : tb.querySelector('[role=tablist]');
      const nothingAbove = () => [...body.children].every((c) => c.contains(tb) || !c.textContent.trim());
      if (bar && !solo) setTimeout(() => { if (bar.isConnected && nothingAbove()) body.before(bar); }, 0);
    }
    const histUl = section.card.noHistory ? null : h('ul', { class: 'timeline' }, busyBlock('историю', { tag: 'li', cls: 'muted' }));
    const histWrap = histUl ? h('details', { class: 'db-blk', hidden: true, open: openHistory }, h('summary', null, 'История изменений'), histUl) : null; // история — внизу, раскрыта после возврата значения
    put(histWrap, 'history');
    body.replaceChildren(...arrange(content, hasTabs));
    ctx.viewed?.(row, titleEl.textContent, kindOf(row));
    const historyRow = row;
    refreshHistory = histUl ? () => loadHistory(histUl, histWrap, historyRow) : null;
    refreshHistory?.();
    if (canEditSection(section) && section.form && (!section.card.editable || section.card.editable(row))) foot.append(h('button', { class: 'btn btn-primary', type: 'button', onclick: () => showForm('edit') }, section.card.editLabel || 'Изменить'));
    buildMenu(rare, hasTabs);
  }
  function arrange(content, forceOne = false) {
    const mode = forceOne ? 'one' : layoutNow();
    if (mode === 'one') return content.map(([el]) => el);
    const flow = [], bottom = [];
    for (const [el, z] of content) {
      if (z === 'history' || (mode === 'wide' && z === 'wide')) bottom.push(el);
      else flow.push(el);
    }
    if (flow.length < 2 && !bottom.length) return content.map(([el]) => el);
    return [h('div', { class: 'dz-box' },
      flow.length ? h('div', { class: 'dz-flow', 'data-layout': mode }, ...flow) : null,
      bottom.length ? h('div', { class: 'dz-flow-wide' }, ...bottom) : null)];
  }
  const buildMenu = (rare, hasTabs = false) => { closeMenu?.(); closeMenu = fillCardMenu({
    menuBox, rare, hasTabs, layouts: LAYOUTS, layoutNow, section, row, body, showView, showForm, doRemove, runAction,
  }); };
  async function loadHistory(ul, wrap, record) {
    if (!section.entityType || !record?.id) { ul.replaceChildren(); return; }
    const request = ++historyRequest;
    try {
      const r = await api('/audit-logs/record', { query: { entityType: section.entityType, entityId: record.id } });
      const rows = section.card.historyItems ? await section.card.historyItems(record, r.items) : r.items;
      if (request !== historyRequest) return;
      if (!rows.length) { ul.replaceChildren(); wrap.hidden = true; return; }
      const label = section.historyLabels || {};
      let names = {}; let flds = [];
      try { flds = (section.form?.fields ? await section.form.fields(record) : []).filter((f) => f?.key); names = Object.fromEntries(flds.map((f) => [f.key, f.label])); } catch { /* без подписей */ }
      const items = rows.filter((x) => usefulEntry(x, names));
      if (request !== historyRequest) return;
      if (!items.length) { ul.replaceChildren(); wrap.hidden = true; return; }
      const historyActions = cardHistoryActions(section, record, flds, names, {
        openForm: (draft) => showForm('edit', null, draft), canRestore: () => !saving && !building && !disposed && row === record,
        setSaving: (active) => { saving = active; },
        onRestored: async (saved) => { if (!disposed) { await showView(saved, { openHistory: true }); ctx.changed?.(); } },
      });
      ul.replaceChildren(...items.map((x) => h('li', null, h('span', { class: 'when' }, dateTime(x.createdAt)), h('span', null, x.label || label[x.action] || actionLabel(x.action)), h('span', { class: 'muted' }, x.userName || ''),
        changeList(x.changes, names, x.first),
        String(x.action || '').endsWith('deleted') && session.canEdit ? h('a', { href: '#trash', class: 'btn btn-ghost btn-sm', title: 'Открыть корзину: там запись можно вернуть', onclick: (e) => { e.preventDefault(); go('trash'); } }, 'В корзине — восстановить') : null,
        historyActions(x))));
      if (wrap) wrap.hidden = false;
    } catch { if (request === historyRequest) { ul.replaceChildren(h('li', { class: 'muted' }, 'История недоступна')); wrap.hidden = false; } }
  }
  function actx() {
    return {
      beginInlineEdit: () => {
        const editButton = foot.querySelector('.btn-primary'); if (!editButton) return () => {};
        inlineEdits.set(editButton, (inlineEdits.get(editButton) || 0) + 1); editButton.hidden = true;
        let released = false;
        return () => { if (released) return; released = true; const rest = (inlineEdits.get(editButton) || 1) - 1; inlineEdits.set(editButton, rest); if (!rest) editButton.hidden = false; };
      },
      edit: async (draft) => { if (await canLeave()) return showForm('edit', draft); },
      reload: async () => { if (await canLeave()) return showView(); },
      setRow: (r) => { if (!disposed) { const shown = showView(r); ctx.changed(); return shown; } }, changed: ctx.changed, close: tryClose,
      refreshHistory: () => { if (!disposed) return refreshHistory?.(); },
      openTab: (key) => { openTab?.(key); },
      run: async (fn) => { if (!(await canLeave())) return false; saving = true; try { await fn(); return true; } finally { saving = false; } },
    };
  }
  async function runAction(a, btn) {
    // дольше четверти секунды — крутилка на кнопке: видно, что дело идёт (замечание 2026-10-22 «тишина»); ОШ2.5 — ui/busy.js
    const done = busyBtn(btn, null, { delay: 250 });
    try { await a.run(row, actx()); } catch (e) { toastError(e, typeof a.label === 'string' ? a.label : ''); } finally { done(); }
  }
  async function doRemove() {
    const removed = row, removingId = id, why = section.remove.blocked?.(row);
    if (why) { toast(why, { error: true }); return; }
    const hint = !section.remove.restore ? '' : section.remove.noTrash ? ' Вернуть можно сразу: кнопка «Отменить» после удаления.' : ' Можно восстановить из корзины.';
    if (!(await confirmDlg('Удалить?', section.remove.text(removed) + hint, { okText: 'Удалить', danger: true }))) return;
    try {
      if (section.remove.password) { if ((await withConfirm(async () => { await section.remove.run(removed); return true; }, { text: 'Удаление требует вашего пароля.' })) === null) return; }
      else await section.remove.run(removed);
      if (!disposed && id === removingId) { destroy(); ctx.close({ removed: true }); }
      ctx.changed();
      toast('Удалено', !section.remove.restore ? {} : { undo: async () => { try { await (section.remove.password ? withConfirm(() => section.remove.restore(removed), { text: 'Восстановление требует вашего пароля.' }) : section.remove.restore(removed)); toast('Восстановлено'); ctx.changed(); } catch (e) { toastError(e); } } });
    } catch (e) { toastError(e); }
  }
  async function showForm(m, init, revert) {
    const isNew = m === 'create';
    if (saving || building || disposed || (!isNew && section.form.editable?.(row) === false)) return;
    building = true;
    let base0;
    try { base0 = isNew ? (await init) || (section.form.initial ? await section.form.initial() : {}) : { ...(section.form.toInitial ? section.form.toInitial(row) : row), ...(init || {}) }; }
    catch (e) { building = false; body.replaceChildren(failBlock(e, () => showForm(m, init, revert), { text: 'Форма не открылась' })); return; }
    const base = revert ? { ...base0, ...revert.values } : base0; // И.3: прежние значения поверх текущих
    clearMenu();
    const who = isNew ? [] : parts(section.card.heading(row));
    const what = kindOf(row) || section.title;
    const custom = isNew ? null : section.card.editTitle?.(row);
    if (isNew) titleEl.replaceChildren(section.newTitle || 'Новая запись');
    else if (custom) titleEl.replaceChildren(...parts(custom));
    else titleEl.replaceChildren(...(what && String(who[0]) !== what ? [what, ' · ', ...who] : who));
    subEl.replaceChildren(isNew ? '' : (section.card.editSub?.(row) || 'изменение'));
    body.replaceChildren(h('div', { class: 'skel', style: { width: '60%' } }), h('p', { class: 'muted' }, 'Загрузка…'));
    foot.replaceChildren();
    let flds, submit;
    try {
      if (section.form.build) form = await section.form.build(base, { ...actx(), saveForm: () => submit?.commit() }); // своя форма раздела (счёт с позициями)
      else { flds = await section.form.fields(isNew ? null : row); form = buildForm(flds, base); }
    } catch (e) { body.replaceChildren(failBlock(e, () => showForm(m, init, revert), { text: 'Форма не открылась' })); return; }
    finally { building = false; }
    if (disposed) return;
    const editor = form;
    const err = h('div', { class: 'form-error', hidden: true });
    const outcome = h('div', { hidden: true });
    body.replaceChildren(...[outcome, err, revert ? h('div', { class: 'fill-note' }, revert.note) : null, form.el].filter(Boolean));
    const saveLabel = section.form.saveLabel || (isNew ? 'Создать' : 'Сохранить');
    const save = h('button', { class: 'btn btn-primary', type: 'button' }, saveLabel);
    submit = formSaveControl(form, save, saveLabel);
    const cancel = formErrors.cancelFormButton(editor, {
      isActive: () => !disposed && form === editor, busy: () => saving || building || editor.busy?.(),
      setSaving: value => { saving = value; }, close: () => {
        if (isNew && !row) { destroy(); ctx.close(); } else return showView(editor.writeOutcomeUnknown ? undefined : row);
      },
    });
    async function saveAttempt(replay) {
      let saved, sent, writeScope;
      const previousId = id;
      const record = row;
      if (disposed || form !== editor || saving || editor.busy?.() || (!replay && (save.disabled || submit.blocked))) return;
      if (!replay && submit.action) return submit.action();
      const done = busyBtn(save, 'Сохраняю…'); err.hidden = true;
      saving = true; cancel.disabled = true;
      const controls = [...body.querySelectorAll('input,textarea,select,button')].map((el) => ({ el, disabled: el.disabled }));
      const finish = () => {
        if (editor.lockWhileSaving) editor.el.inert = false;
        controls.forEach(({ el, disabled }) => { el.disabled = disabled; });
        saving = false; cancel.disabled = false; done(); save.disabled ||= editor.conflicted || submit.blocked; save.textContent = submit.label;
      };
      try {
        const r = form.read();
        if (r.errors) { finish(); return; }
        controls.forEach(({ el }) => { el.disabled = true; });
        // В раскрываемых таблицах после снимка controls могут появиться новые поля.
        if (editor.lockWhileSaving) editor.el.inert = true;
        sent = section.form.toBody(r.values, isNew ? null : record);
        if (replay && !replay.matches(sent)) { finish(); replay.changed(); return; }
        writeScope = captureRequestSession();
        saved = isNew ? await section.form.create(sent) : await section.form.update(record.id, sent, record); // record — для версии записи (C049-1)
      } catch (e) {
        reportError(e, { action: isNew ? 'создать запись' : 'сохранить' });
        finish();
        const unknown = e?.writeOutcomeUnknown === true && writeScope && !disposed && form === editor;
        if (!unknown && !replay && !e?.sessionCancelled && !disposed && form === editor && editor.onError?.(e) !== true) {
          const onStale = !isNew && section.form.onStale && (() => section.form.onStale(form, err, actx()));
          formErrors.showCardSaveError(form, err, e, isNew ? 'создать запись' : 'сохранить', onStale, section.form.focusSaveError);
        }
        if (editor.conflicted) save.disabled = true;
        if (unknown) showUnconfirmedWrite(e, record, sent, writeScope);
        else if (replay && !e?.sessionCancelled) replay.failed(e);
        return;
      }
      // после успешного сохранения — вне try: сбой показа не выдаётся за «Не сохранено» (и повтор не создаст дубль)
      saving = false;
      form = null;
      if (saved && saved.stay) {
        changedAfterSave();
        foot.replaceChildren(h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { destroy(); ctx.close(); } }, 'Закрыть'));
        return;
      }
      if (section.form.closeAfterCreate) { changedAfterSave(); destroy(); ctx.close(); return; }
      (ctx.notify || toast)(isNew ? 'Создано' : 'Сохранено');
      ctx.changed();
      id = saved.id;
      // Ошибка перехода после записи не превращает успешный API-save в «Не сохранено».
      try {
        if (await section.form.afterSave?.(saved, { previousId, isNew }) === true) return;
      } catch (e) { reportError(e, { action: 'открыть сохранённую запись' }); toastError(e, 'открыть сохранённую запись'); }
      if (isNew) ctx.opened?.(saved.id);
      await showView(saved);
      return !disposed && row?.id === saved.id ? saved : undefined;
    }
    save.onclick = () => saveAttempt();
    function showUnconfirmedWrite(error, record, sent, writeScope) {
      editor.writeOutcomeUnknown = true;
      submit.setBlocked(true);
      const review = !isNew && section.form.writeOutcomeReview?.(record, sent);
      formErrors.handleWriteOutcome(outcome, {
        error, recordId: record?.id, sent, writeScope, fields: flds, initial: base, canLeave, review,
        isActive: () => !disposed && !saving && form === editor && row === record,
        allowRetry: section.form.canRetryAfterUnconfirmed?.(sent) === true,
        read: !isNew && record?.id && (review?.read || section.form.readAfterUnconfirmed) ? async () => {
          saving = true;
          try { return await (review?.read || section.form.readAfterUnconfirmed)(record.id); } finally { saving = false; }
        } : null,
        open: fresh => { const shown = showView(fresh); ctx.changed(); return shown; },
        retry: saveAttempt,
      });
    }
    function changedAfterSave() { ctx.changed(); if (ctx.publishChange) ctx.publishChange(); else window.dispatchEvent(new CustomEvent('data-changed')); }
    // readonly: одна кнопка (doneLabel или «Закрыть»); beforeClose пишет отложенные умолчания до возврата к карточке
    if (form.readonly) {
      cancel.textContent = form.doneLabel || 'Закрыть';
      if (form.doneLabel) cancel.classList.add('btn-primary');
      foot.replaceChildren(...[].concat(form.foot || []).filter(Boolean), cancel); // C112 Ф1: form.foot — закреплённая полоса «Осталось N … → Выпустить» слева от «Закрыть»
    } else foot.replaceChildren(save, cancel);
  }
  if (mode === 'create') showForm('create', initial);
  else if (fill && section.form && canEditSection(section)) showView().then(() => (row ? showForm('edit') : null)).then(() => { if (form && fill !== 'edit') formErrors.markFill(body, fill); });
  // card.startEdit(row) — открыть сразу правкой (текст пункта паспорта: панель = поле ввода)
  else if (section.card.startEdit && section.form && canEditSection(section)) showView().then(() => (row && section.card.startEdit(row) ? showForm('edit') : null));
  else showView();
  const handle = {
    close: destroy,
    canLeave,
    get saving() { return !!cardParent(drawer)?.child?.saving || saving || building || !!form?.busy?.(); },
    /** Другая запись в той же панели. false — если в форме несохранённые правки и пользователь остался. */
    async load(nextId) {
      if (!(await canLeave())) return false;
      id = nextId; clearMenu();
      await showView();
      // панель-правка (справочники): другая запись открывается сразу правкой, как первая
      if (section.card.startEdit && section.form && canEditSection(section) && row && section.card.startEdit(row)) showForm('edit');
      body.scrollTop = 0;
      return true;
    },
    get editing() { return !!form; },
    /** В форме несохранённые правки (НВ.4: «Назад» спросит «Выйти без сохранения?»). */
    isDirty: () => !!cardParent(drawer)?.child || saving || building || !!form?.busy?.() || !!(form && form.dirty()),
  };
  return registerCardParent(drawer, body, back, parent, handle, applyDock, () => disposed);
}
