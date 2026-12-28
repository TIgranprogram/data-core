import { api, captureRequestSession } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { actions, badge, button, card, carousel, clamp, confirmDlg, errText, headbar, hint, openCard, readonlyGroup, section, stack, toast } from '../../ui/kit/index.js';
import { allowed } from './project-entry.js';
import { templateBody } from './project-model.js';
import { layouts, seriesExample, templateEndpoint, templateFields, terms } from './project-template.js';

const scopeText = 'В ручном КП и пакете шаблон задаёт макет и серию номера. Введённые условия сохранятся. Если условия пакета не заполнены, сначала проверим бланк фирмы, затем общий бланк. Для КП из ТЗ доступны все настройки.';
const conditions = t => Object.entries(terms).filter(([key]) => t[key]?.trim()).map(([key, title]) => [title, t[key]]);
const layoutName = t => layouts[t.layout] || 'Макет фирмы';

function editTemplate(parent, firm, saved, update) {
  const scope = captureRequestSession('PUT');
  const draft = templateBody(saved.template);
  const initial = JSON.stringify(draft);
  const notice = h('div', { role: 'alert' });
  let working = false, conflict = false, dirty = false, enable;
  function changed() {
    try {
      dirty = JSON.stringify(templateBody(draft)) !== initial;
      if (!conflict) notice.replaceChildren();
      enable?.(dirty && !working && !conflict, 'Сохранить шаблон', save);
    } catch (e) {
      dirty = true;
      if (!conflict) notice.replaceChildren(hint(e.message, 'danger'));
      enable?.(false);
    }
  }
  const fields = stack(...templateFields(draft, changed, true));
  const form = {
    el: stack(hint(scopeText), notice, fields),
    dirty: () => dirty,
    bindSave(fn) { enable = fn; changed(); },
    busy: () => working,
  };
  const editor = openCard({
    title: 'Шаблон фирмы', newTitle: 'Шаблон · ' + firm.name, form: { build: () => form },
  }, { mode: 'create', parent }, { close() {} });
  requestAnimationFrame(() => fields.querySelector('input')?.focus({ preventScroll: true }));

  async function save() {
    if (working || conflict || !saved.canSave || !allowed()) return;
    working = true;
    try {
      const template = templateBody(draft);
      if (!await confirmDlg('Сохранить шаблон «' + firm.name + '»?', 'Настройки станут общими для новых КП этой фирмы. Ранее созданные КП и введённые условия не изменятся.', { okText: 'Сохранить' })) return;
      scope.check();
      if (!parent.isConnected || !form.el.isConnected || !allowed()) return;
      fields.inert = true;
      enable(false, 'Сохраняем…', save);
      const fresh = await api(templateEndpoint(firm.id), { method: 'PUT', body: { version: saved.version, template } });
      if (!parent.isConnected) return;
      editor.close();
      update(fresh, 'Шаблон фирмы сохранён');
    } catch (e) {
      conflict = e.status === 409 || e.writeOutcomeUnknown === true;
      notice.replaceChildren(hint(errText(e), 'danger'));
      if (conflict) notice.append(hint('Ваши правки остались в полях. Скопируйте нужный текст перед загрузкой новой версии.'),
        actions(button({ label: 'Загрузить свежий шаблон', onClick: reload })));
      notice.scrollIntoView({ block: 'nearest' });
    } finally {
      working = fields.inert = false;
      if (form.el.isConnected) enable(!conflict, 'Сохранить шаблон', save);
    }
  }
  async function reload() {
    if (working || !await confirmDlg('Загрузить шаблон заново?', 'Несохранённые правки шаблона будут заменены. Состав КП сохранится.', { okText: 'Загрузить' })) return;
    working = fields.inert = true;
    try {
      scope.check();
      const fresh = await api(templateEndpoint(firm.id));
      if (!form.el.isConnected) return;
      editor.close();
      update(fresh);
    } catch (e) { toast(errText(e), { error: true }); }
    finally { working = fields.inert = false; }
  }
}

// У каждого просмотра свой контейнер. Ответ для предыдущей фирмы не меняет открытый бланк.
function blankPreview(firm, load, opener) {
  const box = h('div', { role: 'status' });
  async function show() {
    box.replaceChildren(hint('Загружаем бланк…'));
    try {
      const { items } = await load();
      if (!box.isConnected) return;
      const own = items.filter(b => b.companyId === firm.id && b.page === 1 && b.url?.startsWith('/uploads/'));
      const blank = own.find(b => b.isDefault) || own[0];
      if (!blank) {
        box.replaceChildren(hint('У фирмы нет бланка первой страницы.', 'warn'));
        return;
      }
      const { el } = carousel([{ url: blank.url }]);
      const image = el.querySelector('img');
      image.alt = 'Бланк первой страницы · ' + firm.name;
      await image.decode();
      box.replaceChildren(el);
    } catch {
      box.replaceChildren(hint('Не удалось загрузить бланк.', 'danger'), button({ label: 'Повторить загрузку бланка', onClick: () => {
        opener.focus({ preventScroll: true });
        return show();
      } }));
    }
  }
  show();
  return section({ title: 'Бланк первой страницы · без позиций и цен', fixed: true, body: box });
}

export function newTemplates(companies) {
  const list = h('div', { 'data-offer-new-templates': '' });
  const detail = h('div', { hidden: true });
  let current, backgrounds;
  const load = () => backgrounds ??= api('/offers/backgrounds').catch(e => { backgrounds = null; throw e; });
  function close() {
    if (!current) return;
    detail.hidden = true;
    detail.replaceChildren();
    current.tile.classList.remove('active');
    current.open.textContent = 'Открыть шаблон';
    current.open.setAttribute('aria-expanded', 'false');
    current.open.focus({ preventScroll: true });
    current = null;
  }
  function select(entry) {
    if (!allowed()) return;
    if (current === entry) { close(); return; }
    close();
    current = entry;
    const { firm, open, tile } = entry;
    open.focus({ preventScroll: true });
    tile.classList.add('active');
    open.textContent = 'Скрыть шаблон';
    open.setAttribute('aria-expanded', 'true');
    const back = button({ label: 'К списку шаблонов', size: 'S', onClick: close });
    entry.info = stack();
    entry.status = h('span', { role: 'status' });
    entry.tools = actions(entry.status, back);
    entry.preview = h('div');
    detail.hidden = false;
    detail.replaceChildren(stack(headbar(h('h2', null, 'Шаблон · ' + firm.name), entry.tools),
      h('div', { 'data-offer-template-view': '' }, entry.preview, entry.info)));
    entry.render();
  }

  for (const firm of companies) {
    const summary = h('div', { 'data-offer-template-summary': '' });
    const open = button({ label: 'Открыть шаблон', title: 'Шаблон · ' + firm.name, size: 'S', onClick: () => select(entry) });
    open.setAttribute('aria-expanded', 'false');
    const tile = card({ size: 'S', title: firm.name, variant: 'table', body: summary,
      badges: [badge(firm.hasBlank ? 'Бланк загружен' : 'Нет бланка для пакета', firm.hasBlank ? 'ok' : 'warn')], actions: [open] });
    // Вся плитка вызывает одну штатную кнопку. Она же доступна с клавиатуры.
    tile.addEventListener('click', event => { if (!event.target.closest('button')) open.click(); }, true);
    const entry = { firm, tile, open, render };
    list.append(tile);
    let saved, error, loading;
    function render() {
      if (!saved) {
        const status = () => error ? actions(hint(errText(error), 'danger'), button({ label: 'Повторить', onClick: fetchTemplate, size: 'S' }))
          : hint('Загружаем шаблон…');
        summary.replaceChildren(status());
        if (current === entry) entry.info.replaceChildren(status());
        return;
      }
      const t = saved.template;
      const rows = conditions(t);
      const [label, value] = rows[0] || [];
      summary.replaceChildren(h('strong', null, layoutName(t)), rows.length
        ? clamp(h('span', null, label + ' · ', h('span', null, value)), { lines: 2 }) : hint('Условия не указаны'));
      if (current !== entry || !allowed()) return;
      // Запрос доступных бланков разрешён только после успешного чтения шаблона этой фирмы.
      if (!entry.preview.childElementCount) entry.preview.append(blankPreview(firm, load, open));
      entry.edit?.remove();
      if (saved.canSave === true) {
        const edit = button({ label: 'Изменить шаблон', size: 'S', onClick: () => {
          entry.status.replaceChildren();
          editTemplate(edit, firm, saved, (data, message) => {
            update(data);
            if (message) entry.status.replaceChildren(badge(message, 'ok'));
            (entry.edit?.isConnected ? entry.edit : open).focus({ preventScroll: true });
          });
        } });
        entry.edit = edit;
        entry.tools.prepend(edit);
      }
      entry.info.replaceChildren(readonlyGroup({ title: 'Оформление', rows: [
        ['Макет PDF', layoutName(t)], ['Фотографии', t.photoSide === 'left' ? 'Слева' : 'Справа'],
        ['Шрифт', t.fontSize && t.fontSize + ' пт'], ['Заголовок', t.accent && badge(t.accent, 'dim', { dot: t.accent })],
      ] }), hint(seriesExample(t.layout)), readonlyGroup({ title: 'Условия и реквизиты для КП из ТЗ', rows }) || hint('Условия не указаны'));
    }
    function update(data) { saved = data; render(); }
    async function fetchTemplate(event) {
      if (loading || !allowed()) return;
      if (event) open.focus({ preventScroll: true });
      loading = true;
      error = null;
      render();
      try { update(await api(templateEndpoint(firm.id))); }
      catch (e) { error = e; render(); }
      finally { loading = false; }
    }
    if (allowed()) fetchTemplate();
    else { open.disabled = true; summary.replaceChildren(hint('Нет доступа к шаблону')); }
  }
  const el = stack(hint(scopeText), list, detail);
  el.addEventListener('keydown', e => {
    if (current && e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close(); }
  }, true);
  return el;
}
