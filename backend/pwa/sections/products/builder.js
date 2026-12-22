import { api, session } from '../../core/api.js';
import { fill, h } from '../../core/dom.js';
import { patch } from '../../core/router.js';
import { actions, badge, button, clamp, confirmDlg, empty, enhanceSelect, field, headbar, hint,
  layout, modal, openCard, posPic, row, section, segmented, select, stack, tabs, textInput, toast } from '../../ui/kit/index.js';
import { fillComposition } from '../comp-editor.js';
import { openBuilderCatalog } from './builder-catalog.js';
import { asChoice, builderBody, hasPosition, normalized, positionName, quantityOf, totals, variantBody } from './builder-model.js';

const typeNames = { module: 'Модуль', material: 'Номенклатура', product: 'Изделие', part: 'Деталь', fastener: 'Метизы', purchased: 'Покупное' };
const counter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 });
const amount = r => r.quantity === null ? 'Проверьте количество' : counter.format(r.quantity) + ' ' + r.unit;
const temporaryId = () => 'tmp-' + crypto.randomUUID();
const unassigned = { id: '', name: 'Без части' };
const small = (label, onClick, options) => button({ label, onClick, size: 'S', ...options });

function showModule(parent, item) {
  const el = h('div');
  const form = { build: () => {
    void fillComposition(el, { id: item.refId, base: '/modules' });
    return { el: stack(h('h3', null, positionName(item)), el), readonly: true, dirty: () => false, doneLabel: 'К конструктору' };
  } };
  openCard({ id: 'builder-module', newTitle: 'Состав модуля', form },
    { mode: 'create', parent }, { changed() {}, close() {} });
}

function dropdown(label, value, options, onChange, force = false) {
  const box = select({ label, options, value, onChange });
  const el = field(label, box);
  enhanceSelect(box, { force });
  return el;
}

async function newPart({ parts, options }) {
  const exists = name => parts.some(part => normalized(part.name) === normalized(name));
  const available = options.filter(o => !exists(o.name));
  let optionId = '', create = !available.length;
  const name = textInput({ label: 'Название части', max: 120 });
  const existing = dropdown('Выберите часть', '', [['', 'Поиск по названию'], ...available.map(o => [o.id, o.name + ' · ' + o.source])],
    value => { optionId = value; }, true);
  existing.hidden = create;
  name.el.hidden = !create;
  const mode = segmented({ label: 'Откуда взять часть', value: 'existing',
    items: [{ key: 'existing', label: 'Из списка' }, { key: 'new', label: 'Новая часть' }],
    onChange: key => {
      create = key === 'new';
      existing.hidden = create;
      name.el.hidden = !create;
      if (create) name.focus();
    } });
  return modal({ title: 'Добавить часть', okText: 'Добавить', body: stack(available.length ? mode.el : null, existing, name.el,
    hint('Часть группирует позиции. Остатки на складе не изменятся.')),
    onOk() {
      const option = !create && available.find(o => o.id === optionId);
      const title = create ? name.value.trim() : option?.name;
      if (!title) throw new Error(create ? 'Введите название части' : 'Выберите часть из списка');
      if (exists(title)) throw new Error('В изделии уже есть такая часть');
      if (create && options.some(o => normalized(o.name) === normalized(title))) throw new Error('Такая часть уже есть. Выберите её из списка.');
      return { id: temporaryId(), name: title, ...(option ? { optionId } : {}) };
    } });
}

function builderForm(data, product, title) {
  let draft = structuredClone(data), previous;
  const choices = new Map();
  const el = h('div');
  const contents = h('div');
  let main, side, wide = false;
  const arrange = () => fill(contents, wide ? layout.related({ main, side }) : stack(main, side));
  // Важна ширина самой панели, её можно менять независимо от ширины экрана.
  const resize = new ResizeObserver(([entry]) => {
    if (!el.isConnected) { resize.disconnect(); return; }
    if (!entry.contentRect.width) return;
    const next = entry.contentRect.width >= 640;
    if (wide !== next) {
      const current = contents.contains(document.activeElement) && document.activeElement;
      wide = next;
      arrange();
      current?.focus?.({ preventScroll: true });
      selectedPart()?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });
  resize.observe(el);
  const photo = product.photo || product.photos?.[0];
  const summary = h('div');
  const status = h('div', { role: 'status' });
  const undo = small('Отменить шаг', () => {
    if (!previous) return;
    ({ draft, active, expanded } = previous);
    previous = undefined;
    paint();
  });
  function remember() {
    previous = { draft: structuredClone(draft), active, expanded };
    undo.disabled = false;
  }
  let edit = data.canEdit, active = data.parts[0]?.id || '', expanded, bind = () => {};
  const initial = JSON.stringify(builderBody(data));
  const changed = () => JSON.stringify(builderBody(draft)) !== initial;
  const dirty = () => changed() || (data.canSelect && choices.size > 0);
  const groups = () => [...draft.parts, unassigned];
  const visible = () => draft.rows.filter(r => r.partId === active);
  const selectedPart = () => main?.querySelector('[role=tab][aria-selected=true]');
  const focusTargets = new Map();

  let quantities = [];
  function sync(numbersOnly = false) {
    const invalid = draft.rows.find(r => !quantityOf(r.quantity));
    const modified = edit && changed();
    const submit = edit ? !invalid && modified : data.canSelect && choices.size > 0;
    bind(submit, edit ? 'Сохранить состав' : 'Сохранить вариант');
    const total = totals(draft.rows, choices);
    title.textContent = 'Конструктор · позиций ' + total.length;
    const open = summary.firstElementChild?.open ?? true;
    const message = invalid ? 'Проверьте количество для «' + positionName(invalid) + '». Нужно число больше нуля, до шести знаков после запятой.'
      : edit ? (modified ? 'Изменения не сохранены' : 'Состав на одно изделие')
        : (data.canSelect ? 'Замены сохранятся отдельным вариантом. Исходное изделие останется прежним.' : 'Только примерка. Сохранять варианты нельзя.');
    fill(status, hint(message, invalid ? 'danger' : undefined));
    if (numbersOnly) {
      total.forEach((value, i) => {
        const label = amount(value);
        if (quantities[i].textContent !== label) quantities[i].textContent = label;
      });
      return;
    }
    quantities = total.map(r => h('strong', null, amount(r)));
    fill(summary, total.length ? section({ title: 'Итого по позициям', count: total.length, open, tone: 'info',
      body: total.map((r, i) => row({ title: r.name, wrap: true, meta: [r.article, r.places > 1 ? 'Мест установки · ' + r.places : ''].filter(Boolean).join(' · '),
        side: quantities[i] })) }) : null);
  }

  function pick(parent, target) {
    const part = groups().find(g => g.id === active);
    openBuilderCatalog(parent, { productId: data.id, part, target,
      check(item) {
        if (!target) return hasPosition(draft.rows, active, item) ? 'Уже в этой части' : '';
        if (target.refId === item.refId || target.alternatives.some(a => a.refId === item.refId)) return 'Уже в списке';
        return normalized(item.unit) !== normalized(target.unit) ? 'Другая единица измерения' : '';
      },
      add(item) {
        remember();
        if (target) target.alternatives.push(item);
        else draft.rows.push({ ...item, key: temporaryId(), partId: active, quantity: 1, alternatives: [] });
        paint(target ? 'replace' : 'count:' + draft.rows.at(-1).key);
      } });
  }

  function details(r) {
    const replace = small('+ Разрешить замену', e => pick(e.currentTarget, r));
    focusTargets.set('replace', replace);
    const move = id => {
      if (id === r.partId) return;
      remember();
      r.partId = active = id;
      paint();
    };
    const destinations = groups().filter(g => g.id === active || !hasPosition(draft.rows, g.id, r));
    return stack(
      destinations.length > 1 ? dropdown('Перенести в часть', r.partId, destinations.map(g => [g.id, g.name]), move) : null,
      h('h3', null, 'Разрешённые замены'),
      r.alternatives.length ? null : hint('Без замен позиция фиксирована.'),
      ...r.alternatives.map(a => row({ title: a.name, meta: a.article, wrap: true,
        action: small('Исключить', () => { remember(); r.alternatives = r.alternatives.filter(x => x !== a); paint('replace'); }, { title: 'Исключить замену · ' + a.name }) })),
      actions(replace, small('Убрать из части', async () => {
        if (!await confirmDlg('Убрать из части?', positionName(r) + '. Карточка в каталоге сохранится.', { okText: 'Убрать' })) return;
        remember();
        draft.rows = draft.rows.filter(x => x !== r);
        expanded = undefined;
        paint();
      }, { kind: 'ghost' })));
  }

  function line(r) {
    const current = asChoice(r, choices);
    const info = [current.article, typeNames[current.materialKind] || typeNames[r.lineType]];
    const below = [];
    let action, qty;
    if (edit) {
      let typing = false;
      const count = textInput({ label: 'Количество, ' + r.unit, value: r.quantity, short: true, inputmode: 'decimal',
        onInput: value => {
          if (!typing) remember();
          typing = true;
          r.quantity = value;
          sync(true);
        } });
      count.input.addEventListener('blur', () => { typing = false; });
      qty = count.el;
      info.push(r.alternatives.length ? 'Замен · ' + r.alternatives.length : 'Без замен');
      action = small(expanded === r.key ? 'Свернуть' : 'Изменить', () => { expanded = expanded === r.key ? undefined : r.key; paint('edit:' + r.key); },
        { title: 'Перенос, замены и удаление связи · ' + r.name });
      focusTargets.set('edit:' + r.key, action);
      focusTargets.set('count:' + r.key, count.input);
      if (expanded === r.key) below.push(details(r));
    } else {
      if (!r.alternatives.length) info.push('Фиксировано');
      else {
        const choice = dropdown('Исполнение', current.refId,
          [r, ...r.alternatives].map(item => [item.refId, positionName(item) + (item === r ? ' · исходное' : '')]),
          refId => {
            if (refId === r.refId) choices.delete(r.key);
            else choices.set(r.key, refId);
            paint('choice:' + r.key);
          });
        focusTargets.set('choice:' + r.key, choice.querySelector('input,select:not([hidden])'));
        below.push(choice);
      }
    }
    if (r.lineType === 'module' && session.sees('modules')) below.push(actions(small('Состав модуля', e => showModule(e.currentTarget, current))));
    return row({ title: current.name, meta: info.filter(Boolean).join(' · '), wrap: true, data: r.key,
      side: edit ? null : h('strong', null, amount(r)), qty, action, below, tone: current === r ? 'neutral' : 'info' });
  }

  function paint(focus) {
    focusTargets.clear();
    const items = visible();
    const groupsToShow = groups().filter(g => g.id || g.id === active || draft.rows.some(r => !r.partId));
    const reset = small('Сбросить выбор', () => { choices.clear(); paint(); }, { disabled: !choices.size });
    const modes = segmented({ label: 'Режим конструктора', fit: true, value: edit ? 'edit' : 'choose',
      items: [{ key: 'edit', label: 'Создание' }, { key: 'choose', label: 'Выбор' }],
      onChange: key => {
        if ((key === 'edit') === edit) return;
        if (dirty()) {
          modes.set(edit ? 'edit' : 'choose');
          toast(edit ? 'Сначала сохраните состав' : 'Сохраните вариант или сбросьте выбор', { tone: 'warn' });
          return;
        }
        edit = key === 'edit';
        choices.clear();
        previous = undefined;
        expanded = undefined;
        paint('mode');
      } });
    if (data.canEdit) focusTargets.set('mode', modes.el.querySelector('[aria-pressed=true]'));
    const addPart = small('+ Часть', async () => {
      const part = await newPart(draft);
      if (!part) return;
      remember();
      draft.parts.push(part);
      active = part.id;
      expanded = undefined;
      paint();
    }, { disabled: draft.parts.length >= 50 });
    const groupBar = tabs({ label: 'Части изделия', value: active, scroll: true,
      items: groupsToShow.map(g => ({ key: g.id, label: g.name.length > 22 ? g.name.slice(0, 20) + '…' : g.name,
        title: g.name.length > 22 ? g.name : undefined, count: draft.rows.filter(r => r.partId === g.id).length })),
      onChange: key => { active = key; expanded = undefined; paint(); } });
    const removeEmpty = edit && active && !items.length ? small('Убрать пустую часть', async () => {
      if (!await confirmDlg('Убрать часть из изделия?', 'Часть со связанными работами убрать нельзя. Справочник останется прежним.', { okText: 'Убрать' })) return;
      remember();
      draft.parts = draft.parts.filter(p => p.id !== active);
      active = draft.parts[0]?.id || '';
      paint();
    }, { kind: 'ghost' }) : null;
    undo.disabled = !previous;
    const controls = actions(edit ? addPart : reset, edit ? small('+ Добавить позицию', e => pick(e.currentTarget), { disabled: draft.rows.length >= 1000 }) : null, removeEmpty, edit ? undo : null,
      !edit && choices.size ? badge('Выбрано замен · ' + choices.size, 'info') : null);
    main = stack(groupBar.el, controls,
      items.length ? stack(...items.map(line)) : empty({ title: 'В этой части нет позиций',
        hint: edit ? (draft.parts.length ? 'Добавьте позицию или выберите другую часть.' : 'Добавьте часть или сразу выберите позицию.') : '' }));
    side = stack(photo ? actions(posPic(photo), product.photoSource === 'passport' ? hint('Вид из паспорта') : null) : null, summary);
    arrange();
    fill(el, stack(
      headbar(h('h3', null, clamp(positionName({ article: data.sku, name: data.name }), { lines: 2 })), data.canEdit ? modes.el : badge('Выбор', 'info')),
      status, contents));
    sync();
    const restore = () => {
      if (!el.isConnected) return;
      const tab = selectedPart();
      const target = focusTargets.get(focus) || tab;
      tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      target?.focus({ preventScroll: true });
      if (target !== tab) target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    if (el.isConnected) restore();
    else requestAnimationFrame(() => {
      // За время открытия пользователь уже мог перейти на другую вкладку.
      if (!el.contains(document.activeElement)) restore();
    });
  }
  paint('mode');
  return {
    el, dirty, lockWhileSaving: true,
    readonly: !data.canEdit && !data.canSelect,
    bindSave(fn) { bind = fn; sync(true); },
    read() {
      if (edit && (!changed() || draft.rows.some(r => !quantityOf(r.quantity)))) return { errors: true };
      if (!edit && (!data.canSelect || !choices.size)) return { errors: true };
      return { values: edit ? builderBody(draft) : variantBody(data, choices) };
    },
  };
}

export function openBuilder(parent, product, ctx) {
  const base = '/showcase/' + product.id + '/builder';
  const title = h('span', null, 'Конструктор');
  let saved;
  const form = {
    closeAfterCreate: true,
    canRetryAfterUnconfirmed: body => !!body.choices,
    build: async () => builderForm(await api(base), product, title),
    toBody: values => values,
    create: async body => {
      const variant = !!body.choices;
      const result = await api(variant ? base + '/variant' : base, { method: variant ? 'POST' : 'PUT', body });
      saved = { variant, result };
      return result;
    },
  };
  return openCard({ id: 'product-builder', newTitle: title, form },
    { mode: 'create', parent }, {
      changed() {},
      close() {
        if (!saved) return;
        ctx.changed();
        if (saved.variant) {
          toast(saved.result.repeated ? 'Открыт ранее созданный вариант' : 'Вариант сохранён');
          patch({ open: saved.result.id, of: 'products', new: undefined, productTab: 'overview' });
        } else {
          toast('Состав сохранён');
          void ctx.reload();
        }
      },
    });
}
