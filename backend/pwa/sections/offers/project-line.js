import { apiBlob } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { buildForm, button, clamp, hint, posPic, row, stack } from '../../ui/kit/index.js';

// Очередь принадлежит одной карточке. После её закрытия отложенные чтения прекращаются.
export function projectThumbnails(project, box) {
  const images = new Map(), queue = [];
  let running = 0;
  function pump() {
    // На время загрузки редактора таблица отсоединена. Очередь нужна при повторном показе.
    if (!box.isConnected) return;
    while (running < 4 && queue.length) {
      const load = queue.shift();
      running++;
      load().finally(() => { running--; pump(); });
    }
  }
  function schedule(load) {
    queue.push(load);
    if (queue.length === 1) requestAnimationFrame(pump);
  }
  let scheduled = false;
  return index => {
    if (queue.length && !scheduled) {
      scheduled = true;
      requestAnimationFrame(() => { scheduled = false; pump(); });
    }
    if (!images.has(index)) images.set(index, projectImage(project, index, schedule));
    return images.get(index);
  };
}

// В таблице читаем защищённый файл только при приближении строки к видимой области.
export function projectImage(project, index, schedule) {
  const size = schedule ? 'sm' : 'lg';
  if (!project.lines[index].image) return posPic(null, size);
  const photo = h('div', null, size === 'sm' ? h('span', { class: 'pic', title: 'Загрузка фото' }) : hint('Загружаю фото…'));
  async function load() {
    try {
      const { blob } = await apiBlob('/offers/projects/' + project.id + '/images/' + index);
      const reader = new FileReader();
      reader.onload = () => photo.replaceChildren(posPic({ url: reader.result }, size));
      reader.onerror = failed;
      reader.readAsDataURL(blob);
    } catch { failed(); }
  }
  function start() {
    if (schedule) schedule(load); else load();
  }
  function failed() {
    photo.replaceChildren(button({ label: size === 'sm' ? 'Повторить' : 'Загрузить фото повторно', size: 'S', onClick: () => { photo.replaceChildren(hint('…')); start(); } }));
  }
  if (size === 'sm' && typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver(entries => {
      if (!photo.isConnected || !entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      start();
    });
    observer.observe(photo);
  } else start();
  return photo;
}

const fields = [
  { section: 'Позиция', fixed: true },
  { key: 'name', label: 'Название', wide: true, required: true, max: 300 },
  { key: 'description', label: 'Характеристики', type: 'textarea', wide: true, max: 1000, rows: 4 },
  { key: 'quantity', label: 'Количество', type: 'number', required: true },
  { key: 'unit', label: 'Единица', required: true, max: 20 },
  { section: 'Цена и расчёт', fixed: true },
  { key: 'basePrice', label: 'Базовая цена, ₽', type: 'number' },
  { key: 'markupPct', label: 'Наценка строки, %', type: 'number' },
  { section: 'Источник и проверка', fixed: true },
  { key: 'priceSource', label: 'Источник цены', max: 300 },
  { key: 'priceUrl', label: 'Ссылка на цену', max: 2048 },
  { key: 'review', label: 'Замечание к строке', type: 'textarea', wide: true, rows: 2, max: 1000 },
];

// Одна форма на позицию в пределах текущей правки проекта. Смена отбора не теряет ввод.
export function lineEditor(line, update) {
  const checks = stack(...line.issues.map(message => hint(message, 'warn')));
  const form = buildForm(fields, line);
  const errors = stack(), calc = stack();
  function changed() {
    checks.replaceChildren(hint('Проверка обновится после сохранения.'));
    errors.replaceChildren();
    update();
  }
  form.el.addEventListener('input', () => {
    for (const f of fields) if (f.key) line[f.key] = form.get(f.key);
    changed();
  });
  const catalogue = stack();
  if (line.productId) {
    const { productId, article } = line;
    const paint = () => catalogue.replaceChildren(row({
      title: line.productId ? 'Изделие в каталоге' : 'Связь будет снята при сохранении',
      meta: clamp(article || line.name), wrap: true,
      action: button({ label: line.productId ? 'Снять привязку' : 'Вернуть привязку', size: 'S', onClick: () => {
        line.productId = line.productId ? null : productId;
        line.article = line.productId ? article : '';
        paint();
        changed();
      } }),
    }));
    paint();
  }
  form.el.children[1].append(calc);
  return { el: stack(form.el, catalogue.childElementCount ? catalogue : null, checks, errors), errors, calc };
}
