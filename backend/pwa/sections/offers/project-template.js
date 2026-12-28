import { api } from '../../core/api.js';
import { actions, buildForm, button, confirmDlg, errText, hint, section, stack, textInput } from '../../ui/kit/index.js';
import { templateBody } from './project-model.js';

export const templateEndpoint = id => '/offers/projects/templates/' + id;
export const layouts = { classic: 'Таблица', compact: 'Письмо', photo: 'Фотолист' };
const examples = { classic: '26-0001', compact: 'Исх. № 00001.2026', photo: 'ПР-001 (сквозная нумерация)' };
export const seriesExample = layout => 'Макет определяет серию номера. Пример для 2026 года — ' + examples[layout] + '.';
const sides = { left: 'Слева', right: 'Справа' };
export const terms = { payment: 'Оплата', delivery: 'Поставка', warranty: 'Гарантия', details: 'Реквизиты' };
const options = choices => Object.entries(choices).map(([value, label]) => ({ value, label }));
const fields = [
  { key: 'layout', label: 'Макет PDF', type: 'select', required: true, options: options(layouts) },
  { key: 'photoSide', label: 'Фотографии', type: 'segment', options: options(sides) },
  { key: 'fontSize', label: 'Размер шрифта, пт', type: 'segment', wide: true, options: ['8', '9', '10', '11', '12'] },
  ...Object.entries(terms).map(([key, label]) => ({ key, label, type: 'textarea', wide: true, rows: 2, max: 1000 })),
];

// И форма проекта, и редактор PDF изменяют только собственную копию настроек.
export function templateFields(draft, changed, layout = false) {
  const inline = layout === 'inline';
  const form = buildForm(layout ? fields.map(f => ({ ...f, wide: !inline })) : fields, draft);
  const color = textInput({ label: inline ? 'Цвет заголовка' : 'Цвет заголовка письма или фотолиста', type: 'color', value: draft.accent });
  if (inline) form.el.querySelector('[name=payment]').closest('label').before(color.el);
  const series = hint(seriesExample(draft.layout));
  series.setAttribute('aria-live', 'polite');
  const update = () => {
    const previous = draft.layout;
    draft.accent = color.value;
    for (const field of fields) draft[field.key] = form.get(field.key);
    if (previous !== draft.layout) series.textContent = seriesExample(draft.layout);
    changed();
  };
  for (const control of inline ? [form.el] : [color.el, form.el]) {
    control.addEventListener('change', update);
    control.addEventListener('input', update);
  }
  return inline ? [form.el, series] : [series, color.el, form.el];
}

// Пока форма открыта, выбор другой фирмы и возврат не теряют локальные изменения.
export function projectTemplate(id, name, saved) {
  const body = stack();
  const notice = stack();
  const caption = document.createTextNode('Загрузка…');
  const panel = section({ title: 'Шаблон · ' + name, plain: true, sub: caption, body });
  let draft, initial;
  function edit(source) {
    draft = templateBody(source);
    caption.data = layouts[draft.layout];
    const controls = templateFields(draft, () => {
      try { templateBody(draft); notice.replaceChildren(); }
      catch (e) { notice.replaceChildren(hint(e.message, 'danger')); }
      caption.data = layouts[draft.layout];
    });
    const reset = button({ label: 'Взять шаблон фирмы', size: 'S', onClick: async () => {
      try {
        const fresh = await api(templateEndpoint(id));
        if (reset.isConnected && await confirmDlg('Взять шаблон фирмы?', 'Оформление и условия в черновике для «' + name +
          '» будут заменены. Наценка сохранится.', { okText: 'Заменить' })) {
          edit(fresh.template);
        }
      } catch (e) { errors.replaceChildren(hint(errText(e), 'danger')); }
    } });
    const errors = stack();
    notice.replaceChildren();
    body.replaceChildren(hint('Правки касаются только этого КП. Для постоянной настройки сохраните черновик и откройте «Настроить оформление».'),
      ...controls, notice, actions(reset), errors);
  }
  async function load() {
    body.replaceChildren(hint('Загружаю шаблон…'));
    try {
      const { template } = await api(templateEndpoint(id));
      edit(template);
      initial = JSON.stringify(draft);
    }
    catch (e) {
      caption.data = 'Не удалось загрузить макет';
      body.replaceChildren(hint(errText(e), 'danger'), button({ label: 'Загрузить шаблон повторно', onClick: load }));
      panel.open = true;
    }
  }
  if (saved) edit(saved);
  else load();
  return { panel,
    snapshot: () => JSON.stringify(draft) === initial ? undefined : draft, read: () => templateBody(draft), reveal(message) {
    panel.open = true;
    if (draft) notice.replaceChildren(hint(name + ' · ' + message, 'danger'));
    requestAnimationFrame(() => (draft ? notice : panel).scrollIntoView({ block: 'center' }));
  } };
}
