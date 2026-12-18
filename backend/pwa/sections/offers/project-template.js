import { api } from '../../core/api.js';
import { actions, buildForm, button, confirmDlg, errText, hint, section, stack, textInput } from '../../ui/kit/index.js';
import { templateBody } from './project-model.js';

export const templateEndpoint = id => '/offers/projects/templates/' + id;
const layouts = { classic: 'Таблица', compact: 'Письмо', photo: 'Фотолист' };
const styles = [
  { layout: 'classic', accent: '#245182', photoSide: 'left' },
  { layout: 'compact', accent: '#147362', photoSide: 'right' },
  { layout: 'photo', accent: '#A74524', photoSide: 'left' },
];
const styleAt = index => styles[index % styles.length];
const sides = { left: 'Слева', right: 'Справа' };
const terms = { payment: 'Оплата', delivery: 'Поставка', warranty: 'Гарантия', details: 'Реквизиты' };
const options = choices => Object.entries(choices).map(([value, label]) => ({ value, label }));
const fields = [
  { key: 'layout', label: 'Макет PDF', type: 'select', required: true, options: options(layouts) },
  { key: 'photoSide', label: 'Фотографии', type: 'segment', options: options(sides) },
  { key: 'fontSize', label: 'Размер шрифта, пт', type: 'segment', wide: true, options: ['8', '9', '10', '11', '12'] },
  ...Object.entries(terms).map(([key, label]) => ({ key, label, type: 'textarea', wide: true, rows: 2, max: 1000 })),
];

// И форма проекта, и редактор PDF изменяют только собственную копию настроек.
export function templateFields(draft, changed, singleColumn = false) {
  const form = buildForm(singleColumn ? fields.map(f => ({ ...f, wide: true })) : fields, draft);
  const color = textInput({ label: 'Цвет заголовка письма или фотолиста', type: 'color', value: draft.accent });
  const update = () => {
    draft.accent = color.value;
    for (const field of fields) draft[field.key] = form.get(field.key);
    changed();
  };
  for (const control of [color.el, form.el]) {
    control.addEventListener('change', update);
    control.addEventListener('input', update);
  }
  return [hint('Таблица печатается с чёрной сеткой, как в Excel. В письме позиции идут списком. В фотолисте рядом с каждым изображением указаны характеристики и стоимость.'), color.el, form.el];
}

// Пока форма открыта, выбор другой фирмы и возврат не теряют локальные изменения.
export function projectTemplate(id, name, saved, changed, index = 0) {
  const body = stack();
  const notice = stack();
  const caption = document.createTextNode('Загрузка…');
  const panel = section({ title: 'Шаблон · ' + name, plain: true, sub: caption, body });
  let draft, initial;
  function edit(source) {
    draft = templateBody(source);
    let currentLayout = draft.layout;
    caption.data = layouts[currentLayout];
    const controls = templateFields(draft, () => {
      try { templateBody(draft); notice.replaceChildren(); }
      catch (e) { notice.replaceChildren(hint(e.message, 'danger')); }
      // Событие change при потере фокуса не должно заменять кнопку между mousedown и click.
      if (currentLayout !== draft.layout) {
        currentLayout = draft.layout;
        caption.data = layouts[currentLayout];
        changed();
      }
    });
    const reset = button({ label: 'Взять шаблон фирмы', size: 'S', onClick: async () => {
      try {
        const fresh = await api(templateEndpoint(id));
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
      ...controls, notice, actions(reset), errors);
  }
  async function load() {
    body.replaceChildren(hint('Загружаю шаблон…'));
    try {
      const { template, version } = await api(templateEndpoint(id));
      edit(version === 0 ? { ...template, ...styleAt(index) } : template);
      initial = JSON.stringify(draft);
    }
    catch (e) {
      caption.data = 'Не удалось загрузить макет';
      body.replaceChildren(hint(errText(e), 'danger'), button({ label: 'Загрузить шаблон повторно', onClick: load }));
      panel.open = true;
    }
    changed();
  }
  if (saved) edit(saved);
  else load();
  return { panel,
    get layout() { return draft?.layout; },
    setLayout(layout) { if (draft && draft.layout !== layout) edit({ ...draft, layout }); },
    snapshot: () => JSON.stringify(draft) === initial ? undefined : draft, read: () => templateBody(draft), reveal(message) {
    panel.open = true;
    if (draft) notice.replaceChildren(hint(name + ' · ' + message, 'danger'));
    requestAnimationFrame(() => (draft ? notice : panel).scrollIntoView({ block: 'center' }));
  } };
}
