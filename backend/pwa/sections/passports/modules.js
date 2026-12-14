import { api } from '../../core/api.js';
import { actions, button, confirmDlg, field, fieldRow, hint, photoDrop, section, select, stack, textInput, uploadPhoto } from '../../ui/kit/index.js';
import { attachProductFile, passportSlot } from '../product-files.js';

export const moduleTotal = (rows) => rows.reduce((sum, row) => sum + (Number(row.qty) || 0), 0);
export const modulesSummary = (rows) => {
  const count = rows.length;
  const word = count === 1 ? 'вид' : count >= 2 && count <= 4 ? 'вида' : 'видов';
  return `${count} ${word}, всего ${moduleTotal(rows)} шт.`;
};
const photoIdOf = (row) => String(row.photoId?.id || row.photoId?._id || row.photoId || '');
const photoList = (data) => Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
function isProductImage(row) {
  const file = row.photoId;
  if (!file || typeof file !== 'object' || !photoIdOf(row) || !file.storageUrl) return false;
  const mime = file.mimeType || file.mime;
  return mime ? /^image\//i.test(mime) : /\.(?:png|jpe?g|webp|gif|bmp|tiff?|avif)(?:[?#]|$)/i.test(file.storageUrl);
}

export function moduleRows(value) {
  const rows = typeof value === 'string' ? JSON.parse(value || '[]') : value;
  if (rows?.length > 20) throw new Error('Не больше 20 модулей');
  return (Array.isArray(rows) ? rows : []).map(({ name, dims, qty, photoId }, index) => {
    const title = String(name || '').trim();
    const size = String(dims || '').trim();
    if (!title || title.length > 120) throw new Error(`Модуль ${index + 1}: укажите название (до 120 символов)`);
    if (size.length > 60) throw new Error(`Модуль ${index + 1}: габариты — до 60 символов`);
    if (!Number.isInteger(Number(qty)) || qty < 1 || qty > 10000) throw new Error(`Модуль ${index + 1}: количество — целое от 1 до 10000`);
    return { name: title, qty: Number(qty), ...(size ? { dims: size } : {}), ...(photoId ? { photoId } : {}) };
  });
}

export function modulesEditor({ value, productId = () => '', canEdit = true, save, onDone, explicit = false, externalControls = false }) {
  const el = stack();
  const error = hint('', 'warn');
  error.setAttribute('role', 'alert');
  let rows = [];
  let supplied = false;
  let photoProduct;
  let photos = [];
  let request = 0;
  let saved;
  let tail = Promise.resolve();
  let sequence = 0;
  let saving = false;
  const uploads = new Set();
  const stagedPhotos = new Map();
  const photoSelection = new WeakMap();
  const busy = () => saving || uploads.size > 0;
  const dirty = () => {
    try { return JSON.stringify(moduleRows(rows)) !== saved; } catch { return true; }
  };
  const addButton = canEdit ? button({ label: 'Добавить модуль', size: 'S', onClick: addRow }) : null;
  const saveButton = explicit && canEdit ? button({ label: 'Сохранить модули', kind: 'primary', size: 'S', onClick: async () => {
    if (await commit()) onDone?.();
  } }) : null;

  const status = hint('');
  status.setAttribute('role', 'status');
  const controls = saveButton ? stack(status, error, actions(addButton, saveButton)) : null;

  function addRow() {
    if (saving || rows.length >= 20) return;
    supplied = true;
    rows.push({ name: '', dims: '', qty: 1, photoId: '' });
    draw();
    if (explicit) changed();
    el.querySelectorAll('input[aria-label="Название"]')[rows.length - 1]?.focus();
  }

  function syncSave() {
    if (addButton) addButton.disabled = saving || rows.length >= 20;
    if (!saveButton) return;
    status.textContent = saving ? 'Сохраняю модули…' : uploads.size ? 'Загружаю рисунок…' : '';
    status.hidden = !status.textContent;
    saveButton.disabled = busy() || !dirty();
    saveButton.classList.toggle('is-busy', saving);
    el.setAttribute('aria-busy', String(busy()));
  }

  async function commit() {
    if (!save || !canEdit || busy()) return false;
    let next;
    try { next = moduleRows(rows); } catch (e) { report(e.message); return false; }
    if (JSON.stringify(next) === saved) return true;
    saving = true;
    el.inert = true;
    syncSave();
    report();
    try {
      const pid = productId();
      const offered = photos.filter((file) => file.kind !== 'module').map(photoIdOf);
      const links = [...new Set(next.map((row) => row.photoId).filter((id) => id && (stagedPhotos.has(id) || offered.includes(id))))];
      if (links.length) {
        const fresh = photoList(await api(`/products/${pid}/photos?purpose=passport`, { fresh: true }));
        const linked = new Set(fresh.filter((file) => file.kind === 'module').map(photoIdOf));
        for (const id of links) {
          if (pid !== productId() || (stagedPhotos.has(id) && stagedPhotos.get(id).productId !== pid)) throw new Error('Рисунок выбран для другого изделия');
          if (!linked.has(id)) await attachProductFile(pid, id, 'passport', 'module');
        }
      }
      if (await save(next) === false) throw new Error('Не удалось сохранить модули. Повторите сохранение.');
      saved = JSON.stringify(next);
      return true;
    } catch (e) {
      report(e?.message || 'Не удалось сохранить модули. Повторите сохранение.');
      return false;
    } finally {
      saving = false;
      el.inert = false;
      syncSave();
    }
  }

  async function stagePhoto(item, pid, file, purpose) {
    if (saving || uploads.has(item) || !rows.includes(item) || pid !== productId()) throw new Error('Загрузка для этой строки недоступна');
    const before = photoSelection.get(item);
    uploads.add(item);
    syncSave();
    try {
      const photo = await uploadPhoto(file, purpose);
      if (pid === productId() && rows.includes(item) && photoSelection.get(item) === before) {
        const rec = { kind: 'module', photoId: { id: photo.id, originalFilename: photo.name, storageUrl: photo.url, variants: { thumb: { storageUrl: photo.thumb } } } };
        stagedPhotos.set(photo.id, { productId: pid, rec });
        item.photoId = photo.id;
        changed();
        for (const update of photoUpdates) update();
      }
      return photo;
    } finally {
      uploads.delete(item);
      syncSave();
    }
  }

  function report(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function changed() {
    supplied = true;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (explicit) { report(); syncSave(); return; }
    if (!save) return;
    const version = ++sequence;
    let next;
    try { next = moduleRows(rows); } catch (e) { report(e.message); return; }
    report();
    tail = tail.then(async () => {
      if (JSON.stringify(next) === saved) return;
      try {
        await save(next);
        saved = JSON.stringify(next);
      } catch (e) {
        if (version === sequence) report(e.message);
      }
    });
  }

  async function loadPhotos() {
    const id = productId();
    if (id === photoProduct) return;
    photoProduct = id;
    photos = [];
    const version = ++request;
    for (const update of photoUpdates) update();
    if (!id) return;
    try {
      const passport = api(`/products/${id}/photos?purpose=passport`).then(photoList);
      if (explicit) {
        const [drawings, gallery, product] = await Promise.all([
          passport, api(`/products/${id}/photos`).then(photoList), api(`/showcase/${id}`),
        ]);
        if (version !== request) return;
        const productPhotos = (product.photos || []).map(({ id: photoId, url, thumb }, index) => ({
          photoId: { id: photoId, storageUrl: url, originalFilename: `Фото изделия ${index + 1}`, variants: { thumb: { storageUrl: thumb } } },
        }));
        const byId = new Map();
        for (const file of [...productPhotos, ...gallery, ...drawings].filter(isProductImage)) {
          const key = photoIdOf(file);
          if (byId.get(key)?.kind !== 'module') byId.set(key, file);
        }
        photos = [...byId.values()];
      } else {
        const drawings = await passport;
        if (version !== request) return;
        photos = drawings.filter((file) => file.kind === 'module');
      }
      for (const update of photoUpdates) update();
    } catch (e) {
      if (version === request) report(e.message);
    }
  }

  let photoUpdates = [];
  function draw() {
    photoUpdates = [];
    const parts = rows.map((item, index) => {
      const input = (key, label, options = {}) => {
        const f = textInput({ label, value: item[key], disabled: !canEdit, ...options, onInput: (v) => {
          item[key] = v;
          if (explicit) { total.textContent = totalText(); changed(); }
        } });
        if (!explicit) f.input.addEventListener('blur', () => { total.textContent = totalText(); changed(); });
        return f.el;
      };
      const pictures = stack();
      const updatePicture = () => {
        const picker = pictures.querySelector('select');
        const restoreFocus = explicit && picker && picker === document.activeElement;
        const pid = productId();
        const available = [...photos];
        for (const [id, staged] of stagedPhotos) {
          if (staged.productId === pid && !available.some((p) => photoIdOf(p) === id)) available.push(staged.rec);
        }
        const rec = available.find((p) => photoIdOf(p) === item.photoId);
        const options = [['', 'Без рисунка'], ...available.map((p, i) => [photoIdOf(p), p.photoId?.originalFilename || p.photoId?.originalName || `Рисунок ${i + 1}`])];
        if (item.photoId && !rec) options.push([item.photoId, 'Прикреплённый рисунок']);
        pictures.replaceChildren(...[
          canEdit ? field('Рисунок модуля', select({ options, value: item.photoId, onChange: (id) => {
            photoSelection.set(item, (photoSelection.get(item) || 0) + 1);
            item.photoId = id; updatePicture(); changed();
          } })) : null,
          rec ? passportSlot({ kind: 'module', label: 'Рисунок модуля', rec, canEdit: false }) : null,
          canEdit && pid ? photoDrop({ purpose: 'passport', pickText: 'Загрузить рисунок',
            ...(explicit ? { uploadFile: (file, purpose) => stagePhoto(item, pid, file, purpose) } : {}),
            attach: async (id) => {
              if (explicit || pid !== productId() || !rows.includes(item)) return;
              await attachProductFile(pid, id, 'passport', 'module');
              if (pid === productId() && rows.includes(item)) {
                item.photoId = String(id);
                changed();
                photoProduct = undefined;
                await loadPhotos();
              }
            },
          }) : null,
        ].filter(Boolean));
        if (restoreFocus) pictures.querySelector('select')?.focus({ preventScroll: true });
      };
      photoUpdates.push(updatePicture);
      updatePicture();
      const move = (offset, e) => {
        if (saving) return;
        const from = rows.indexOf(item), to = from + offset;
        if (from < 0 || to < 0 || to >= rows.length) return;
        const direction = e.currentTarget.textContent;
        [rows[from], rows[to]] = [rows[to], rows[from]];
        draw();
        changed();
        const controls = [...el.querySelectorAll('button')].filter((b) => b.textContent === direction);
        (controls[to]?.disabled ? el.querySelectorAll('input[aria-label="Название"]')[to] : controls[to])?.focus();
      };
      return section({ title: `Модуль ${index + 1}`, fixed: true, body: stack(
        input('name', 'Название', { max: 120, required: true }),
        fieldRow(input('dims', 'Габариты', { max: 60, placeholder: '2000×1200×90 мм' }),
          input('qty', 'Количество, шт.', { max: 5, inputmode: 'numeric', short: true, required: true })),
        pictures,
        // модуль с рисунком или названием — спросить: случайный клик не должен стирать работу (хвост C095)
        canEdit ? actions(
          explicit && rows.length > 1 ? button({ label: 'Выше', title: `Поднять модуль ${index + 1}`, size: 'S', disabled: index === 0, onClick: (e) => move(-1, e) }) : null,
          explicit && rows.length > 1 ? button({ label: 'Ниже', title: `Опустить модуль ${index + 1}`, size: 'S', disabled: index === rows.length - 1, onClick: (e) => move(1, e) }) : null,
          button({ label: 'Убрать', size: 'S', onClick: async () => {
            if ((item.photoId || String(item.name || '').trim()) && !(await confirmDlg(`Убрать модуль ${index + 1}?`,
              `${String(item.name || '').trim() || 'Модуль'}${item.photoId ? ' и рисунок пропадут из паспорта' : ' пропадёт из паспорта'}. Сохранённые файлы изделия останутся на месте.`,
              { okText: 'Убрать', danger: true }))) return;
            const at = rows.indexOf(item);
            if (saving || at < 0) return;
            rows.splice(at, 1); draw(); changed();
          } })) : null,
      ) });
    });
    el.replaceChildren(...[
      !rows.length ? hint('Изделие собирается из модулей? Добавьте модули') : null,
      ...parts,
      rows.length >= 2 ? total : null,
      controls ? null : error,
      controls && !externalControls ? controls : null,
      !explicit && canEdit ? actions(
        addButton,
        onDone && rows.length ? button({ label: 'Свернуть модули', size: 'S', onClick: async () => {
          changed(); await tail; if (error.hidden) onDone();
        } }) : null,
      ) : null,
    ].filter(Boolean));
    total.textContent = totalText();
    syncSave();
  }

  const totalText = () => `Итого модулей: ${moduleTotal(rows)} шт.`;
  const total = hint('');
  const editor = {
    el, controls, loadPhotos, dirty, busy,
    async flush() {
      if (explicit) {
        if (!await commit()) throw new Error(error.textContent || 'Дождитесь окончания загрузки рисунка');
        return;
      }
      if (!save) return;
      changed();
      await tail;
      if (!error.hidden) throw new Error(error.textContent);
    },
    get value() { return supplied ? JSON.stringify(rows) : ''; },
    set value(next) {
      supplied = next != null && next !== '';
      const list = typeof next === 'string' ? JSON.parse(next || '[]') : next;
      rows = (Array.isArray(list) ? list : []).map((row) => ({ ...row, photoId: photoIdOf(row) }));
      saved = JSON.stringify(moduleRows(rows));
      stagedPhotos.clear();
      report();
      draw();
    },
  };
  editor.value = value;
  return editor;
}
