import { api, captureRequestSession } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { actions, badge, button, carousel, confirmDlg, errText, hint, readonlyGroup, section, segmented, stack } from '../../ui/kit/index.js';
import { busyBtn } from '../../ui/kit/busy.js';
import { allowed } from './project-entry.js';
import { templateBody } from './project-model.js';
import { layouts, seriesExample, templateEndpoint, templateFields, terms } from './project-template.js';

const scopeText = 'Для ручного КП и пакета шаблон задаёт макет и серию номера. Введённые условия сохранятся. Если условия пакета не заполнены, сначала проверим бланк фирмы, затем общий бланк. Для КП из ТЗ доступны все настройки.';
const forbidden = e => e.status === 403 || e.status === 404;

// Сигнал сеанса живёт дольше карточек. Не удерживаем закрытые редакторы со всеми полями.
function clearOnLogout(signal, el) {
  const ref = new WeakRef(el);
  signal.addEventListener('abort', () => ref.deref()?.dispatchEvent(new Event('session-ended')), { once: true });
}

function viewTemplate(t) {
  const rows = Object.entries(terms).filter(([key]) => t[key]?.trim()).map(([key, title]) => [title, t[key]]);
  return stack(badge('Только просмотр', 'dim'), readonlyGroup({ title: 'Оформление', rows: [
    ['Макет PDF', layouts[t.layout]], ['Фотографии', t.photoSide && (t.photoSide === 'left' ? 'Слева' : 'Справа')],
    ['Шрифт', t.fontSize && t.fontSize + ' пт'], ['Заголовок', t.accent && badge(t.accent, 'dim', { dot: t.accent })],
  ] }), hint(seriesExample(t.layout)), readonlyGroup({ title: 'Условия и реквизиты для КП из ТЗ', rows }) || hint('Условия не указаны'));
}

function editTemplate(firm, saved, ctx, message) {
  const draft = templateBody(saved.template);
  const initial = JSON.stringify(draft);
  const status = h('div', { role: 'status' }, message && badge(message, 'ok'));
  const save = button({ label: 'Сохранить шаблон', kind: 'primary', disabled: true, onClick: () => { void submit(); } });
  const reset = button({ label: 'Отменить правки', disabled: true, onClick: revert });
  let blocked = false;
  function changed() {
    if (blocked) return;
    try {
      const dirty = JSON.stringify(templateBody(draft)) !== initial;
      ctx.dirty(dirty);
      save.disabled = reset.disabled = !dirty;
      status.replaceChildren();
    } catch (e) {
      ctx.dirty(true);
      save.disabled = true;
      reset.disabled = false;
      status.replaceChildren(hint(e.message, 'danger'));
    }
  }
  const [fields, series] = templateFields(draft, changed, 'inline');
  const controls = actions(save, reset, status);
  const el = stack(fields, controls, series);
  async function submit() {
    if (blocked || !ctx.active() || save.disabled) return;
    const template = templateBody(draft);
    if (!await confirmDlg('Сохранить шаблон «' + firm.name + '»?', 'Настройки станут общими для новых КП этой фирмы. Ранее созданные КП и введённые условия не изменятся.', { okText: 'Сохранить' })) return;
    if (!ctx.active()) return;
    const done = busyBtn(save);
    ctx.lock(true);
    try {
      ctx.scope.check();
      // При обрыве сверяем новую версию вручную. Не повторяем PUT по таймеру.
      const fresh = await api(templateEndpoint(firm.id), { method: 'PUT', noWait: true, body: { version: saved.version, template } });
      ctx.replace(fresh, 'Шаблон фирмы сохранён');
    } catch (e) {
      if (forbidden(e)) return ctx.revoke();
      blocked = e.status === 409 || e.writeOutcomeUnknown || e.status === 0 || e.status >= 500;
      status.replaceChildren(hint(blocked && e.status !== 409 ? 'Сохранение не подтверждено. Проверьте шаблон фирмы.' : errText(e), 'danger'));
      if (blocked) {
        reset.textContent = 'Загрузить свежий шаблон';
        status.append(hint('Ваши правки остались в полях. Скопируйте нужный текст перед загрузкой новой версии.'));
      }
    } finally {
      done();
      if (blocked) save.disabled = true;
      ctx.lock(false);
    }
  }
  async function revert() {
    if (!ctx.active()) return;
    if (!await confirmDlg(blocked ? 'Загрузить шаблон заново?' : 'Отменить правки шаблона «' + firm.name + '»?',
      'Несохранённые правки этого шаблона исчезнут. Состав и условия КП сохранятся.', { okText: blocked ? 'Загрузить' : 'Отменить правки' })) return;
    if (!ctx.active()) return;
    ctx.lock(true);
    try {
      ctx.scope.check();
      const fresh = blocked ? await api(templateEndpoint(firm.id), { fresh: true }) : saved;
      ctx.replace(fresh);
    } catch (e) {
      if (forbidden(e)) return ctx.revoke();
      status.replaceChildren(hint(errText(e), 'danger'));
    }
    finally { ctx.lock(false); }
  }
  return el;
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
  return section({ title: 'Бланк первой страницы', fixed: true, body: stack(box, hint('Бланк без позиций и цен. Нажмите на лист для увеличения.')) });
}

export function newTemplates(companies, first, onChange) {
  const entries = companies.map(firm => ({ firm, info: stack(), dirty: false }));
  const scope = captureRequestSession('PUT');
  const el = h('div', { 'data-offer-template-view': '' });
  let current, backgrounds, working = false;
  const load = () => backgrounds ??= api('/offers/backgrounds').catch(e => { backgrounds = null; throw e; });
  const switcher = segmented({ label: 'Шаблон фирмы', fit: true, scroll: true, value: first,
    items: companies.map(firm => ({ key: firm.id, label: firm.name })), onChange: select });
  const selector = actions(h('strong', null, 'Фирма'), switcher.el);
  const pending = () => entries.filter(e => e.dirty);
  el.addEventListener('session-ended', () => {
    backgrounds = current = null;
    entries.length = 0;
    selector.replaceChildren();
    el.replaceChildren(hint('Сеанс изменился. Откройте КП заново.', 'warn'));
    onChange();
  }, { once: true });
  clearOnLogout(scope.signal, el);
  function denied() {
    if (scope.signal.aborted) return true;
    if (allowed()) return false;
    el.replaceChildren(hint('Нет доступа к шаблонам', 'warn'));
    return true;
  }
  function select(id) {
    if (denied()) return;
    const entry = entries.find(e => e.firm.id === id) || entries[0];
    current = entry;
    switcher.set(entry.firm.id);
    entry.opener = switcher.buttons[entries.indexOf(entry)];
    entry.preview = h('div');
    el.replaceChildren(stack(entry.preview, hint(scopeText)), section({ title: 'Общий шаблон · ' + entry.firm.name, fixed: true,
      body: entry.info }));
    if (entry.loaded) preview(entry);
    else if (!entry.loading && !entry.revoked) fetchTemplate(entry);
  }
  function preview(entry) {
    if (current === entry && allowed()) entry.preview.replaceChildren(blankPreview(entry.firm, load, entry.opener));
  }
  function install(entry, data, message) {
    const { firm, info } = entry;
    const ctx = {
      scope,
      active: () => !working && current === entry && info.isConnected && !denied(),
      revoke() {
        entry.loaded = false;
        entry.revoked = true;
        backgrounds = null;
        entry.preview.replaceChildren();
        const cancel = button({ label: 'Отменить правки', onClick: async () => {
          if (!await confirmDlg('Отменить правки шаблона «' + firm.name + '»?', 'Состав и условия КП сохранятся.', { okText: 'Отменить правки' })) return;
          ctx.dirty(false);
          cancel.remove();
          entry.opener.focus();
        } });
        info.replaceChildren(actions(hint('Шаблон фирмы больше недоступен.', 'warn'), cancel));
      },
      lock(value) {
        working = selector.inert = el.inert = value;
        onChange();
        if (!value) entry.opener.focus({ preventScroll: true });
      },
      dirty(value) { if (entry.dirty !== value) { entry.dirty = value; onChange(); } },
      replace(fresh, text) {
        if (!info.isConnected || scope.signal.aborted) return;
        install(entry, fresh, text);
      },
    };
    info.replaceChildren(data.canSave === true && allowed() ? editTemplate(firm, data, ctx, message) : viewTemplate(data.template));
    entry.loaded = true;
    ctx.dirty(false);
  }
  async function fetchTemplate(entry) {
    if (entry.loading || denied()) return;
    entry.loading = true;
    entry.info.replaceChildren(hint('Загружаем шаблон…'));
    try {
      const data = await api(templateEndpoint(entry.firm.id));
      if (scope.signal.aborted || denied()) return;
      install(entry, data);
      preview(entry);
    } catch (e) {
      if (scope.signal.aborted) return;
      entry.info.replaceChildren(actions(hint(errText(e), 'danger'), button({ label: 'Повторить', onClick: () => {
        entry.opener.focus({ preventScroll: true });
        return fetchTemplate(entry);
      } })));
    } finally { entry.loading = false; }
  }
  select(first);
  return { selector, el, pending: () => pending().map(e => e.firm.name), busy: () => working,
    review() {
      const entry = pending()[0];
      if (entry) { select(entry.firm.id); entry.opener.focus(); }
    } };
}
