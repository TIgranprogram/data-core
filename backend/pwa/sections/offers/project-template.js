import { api } from '../../core/api.js';
import { actions, buildForm, button, confirmDlg, errText, hint, readonlyGroup, section, stack, textInput, toast } from '../../ui/kit/index.js';
import { templateBody } from './project-model.js';

const endpoint = id => '/offers/projects/templates/' + id;
const layouts = { classic: 'Классическая', compact: 'Компактная', photo: 'Акцент на фото' };
const sides = { left: 'Слева', right: 'Справа' };
const terms = { payment: 'Оплата', delivery: 'Поставка', warranty: 'Гарантия', details: 'Реквизиты' };
const options = choices => Object.entries(choices).map(([value, label]) => ({ value, label }));
const fields = [
  { key: 'layout', label: 'Таблица', type: 'select', required: true, options: options(layouts) },
  { key: 'photoSide', label: 'Фотографии', type: 'segment', options: options(sides) },
  { key: 'fontSize', label: 'Размер шрифта, пт', type: 'segment', wide: true, options: ['8', '9', '10', '11', '12'] },
  ...Object.entries(terms).map(([key, label]) => ({ key, label, type: 'textarea', wide: true, rows: 2, max: 1000 })),
];

// Пока форма открыта, выбор другой фирмы и возврат не теряют локальные изменения.
export function projectTemplate(id, name, saved, changed) {
  const body = stack();
  const notice = stack();
  const panel = section({ title: 'Шаблон · ' + name, plain: true, body });
  let draft, initial;
  function edit(source) {
    draft = templateBody(source);
    const form = buildForm(fields, draft);
    const color = textInput({ label: 'Цвет оформления', type: 'color', value: draft.accent, onInput: value => { draft.accent = value; } });
    const update = () => {
      for (const field of fields) draft[field.key] = form.get(field.key);
      try { templateBody(draft); notice.replaceChildren(); }
      catch (e) { notice.replaceChildren(hint(e.message, 'danger')); }
    };
    form.el.addEventListener('change', update);
    form.el.addEventListener('input', update);
    const reset = button({ label: 'Взять шаблон фирмы', size: 'S', onClick: async () => {
      try {
        const fresh = await api(endpoint(id));
        if (reset.isConnected && await confirmDlg('Взять шаблон фирмы?', 'Оформление и условия в этом проекте для «' + name +
          '» будут заменены. Наценка сохранится.', { okText: 'Заменить' })) {
          edit(fresh.template);
          changed();
        }
      } catch (e) { errors.replaceChildren(hint(errText(e), 'danger')); }
    } });
    const errors = stack();
    notice.replaceChildren();
    body.replaceChildren(hint('Изменения действуют в этом проекте. Сохраните его, чтобы проверить PDF и Excel.'),
      color.el, form.el, notice, actions(reset), errors);
  }
  async function load() {
    body.replaceChildren(hint('Загружаю шаблон…'));
    try { edit((await api(endpoint(id))).template); initial = JSON.stringify(draft); }
    catch (e) {
      body.replaceChildren(hint(errText(e), 'danger'), button({ label: 'Загрузить шаблон повторно', onClick: load }));
      panel.open = true;
    }
    changed();
  }
  if (saved) edit(saved);
  else load();
  return { panel, snapshot: () => JSON.stringify(draft) === initial ? undefined : draft, read: () => templateBody(draft), reveal(message) {
    panel.open = true;
    if (draft) notice.replaceChildren(hint(name + ' · ' + message, 'danger'));
    requestAnimationFrame(() => (draft ? notice : panel).scrollIntoView({ block: 'center' }));
  } };
}

function summary(t, title) {
  return readonlyGroup({ title, rows: [
    ['Таблица', layouts[t.layout]], ['Фото', sides[t.photoSide]], ['Шрифт', t.fontSize + ' пт'], ['Цвет', t.accent],
    ...Object.entries(terms).map(([key, label]) => [label, t[key] || '—']),
  ] });
}

// На будущие проекты влияет только отдельная подтверждённая запись по версии общего шаблона.
export function savedTemplate(firm, name, ctx) {
  if (!firm.template) return null;
  const current = templateBody(firm.template);
  const comparison = stack();
  const panel = section({ title: 'Оформление и условия', plain: true, body: stack(summary(current), comparison) });
  const url = endpoint(firm.companyId);
  async function load() {
    comparison.replaceChildren(hint('Сверяю с шаблоном фирмы…'));
    try {
      const { template, version, canSave } = await api(url);
      if (JSON.stringify(templateBody(template)) === JSON.stringify(current)) {
        comparison.replaceChildren(hint('Совпадает с шаблоном фирмы.'));
        return;
      }
      const save = button({ label: 'Сохранить для будущих КП', size: 'S', onClick: async () => {
        if (!await confirmDlg('Обновить шаблон фирмы?', 'Новые КП от «' + name + '» получат оформление, реквизиты и условия этого проекта. Сохранённые проекты останутся прежними.', { okText: 'Обновить' })) return;
        if (!save.isConnected) return;
        try {
          await ctx.run(async () => {
            await api(url, { method: 'PUT', body: { version, template: current } });
            comparison.replaceChildren(hint('Шаблон фирмы обновлён.'));
            toast('Сохранено для будущих КП');
          });
        } catch (e) { failed(e); }
      } });
      comparison.replaceChildren(...(canSave ? [summary(template, 'Сейчас в шаблоне фирмы'), actions(save)]
        : [hint('Условия или оформление проекта отличаются от шаблона фирмы.')]));
    } catch (e) { failed(e); }
  }
  function failed(e) {
    comparison.replaceChildren(hint(errText(e), 'danger'), button({ label: 'Проверить шаблон фирмы', onClick: load }));
  }
  panel.addEventListener('toggle', () => { if (panel.open && !comparison.childElementCount) load(); });
  return panel;
}
