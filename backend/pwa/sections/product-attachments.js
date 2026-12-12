import { api, captureRequestSession, session, PREFIX } from '../core/api.js';
import { h } from '../core/dom.js';
import { button, fileButton, section, stack, table, empty, actions, toast, toastError, confirmDlg, busyBlock, failBlock } from '../ui/kit/index.js';

/**
 * Блок «Вложения» в карточке изделия (ВЛ-1, FE-1; ПМ-1 2026-11-06): одна свёрнутая секция «Вложения · N», внутри на каждый вид
 * из справочника «Виды вложений» — свёрнутая секция «Чертежи · 2» с файлами и кнопкой «Загрузить файлы»; пустой вид — одна строка. Загрузка — XHR с прогрессом и «Отмена»,
 * скачивание — по одноразовому тикету, удаление — только admin. Сервер: modules/productattachments.
 */
const sizeText = (n) => (!n ? '0 КБ' : n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} ГБ` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);
const dateText = (d) => { const t = d ? new Date(d) : null; return t && !isNaN(t) ? t.toLocaleDateString('ru-RU') : ''; };
const canUpload = () => session.canEditOrders; // как на сервере: admin, manager

/** Понятный отказ сервера: формат / размер / место; текст сервера по-русски — как есть. */
export function uploadFailText(status, body) {
  let msg = '';
  try { const j = JSON.parse(body || '{}'); msg = Array.isArray(j.message) ? j.message.join('; ') : j.message || ''; } catch { /* не JSON */ }
  const ru = /[а-яё]/i.test(msg);
  if (status === 0) return 'Нет связи с сервером. Проверьте интернет и повторите.';
  if (status === 413) return 'Файл слишком большой. Максимум — 512 МБ.';
  if (status === 507) return 'На сервере не хватает места для файлов. Сообщите администратору.';
  if (status === 401) return 'Сессия закончилась — войдите снова.';
  if (status === 403) return 'Загружать файлы может администратор или менеджер.';
  if (ru && [400, 404, 409, 415, 422].includes(status)) return msg;
  return 'Файл не загрузился. Проверьте формат и размер и повторите.';
}

/** Один файл: POST multipart с прогрессом. handle.abort() — отмена. Возвращает { promise, abort }. */
function sendFile(productId, typeId, file, context, onProgress) {
  const xhr = new XMLHttpRequest();
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, context.signal]);
  const stop = () => xhr.abort();
  const promise = new Promise((resolve, reject) => {
    const fail = (status, body, extra) => reject(Object.assign(new Error(uploadFailText(status, body)), { status, ...extra }));
    const go = (retry) => {
      try { context.check(); signal.throwIfAborted(); } catch { fail(0, '', { aborted: true }); return; }
      xhr.open('POST', `${PREFIX}/api/products/${productId}/attachments?typeId=${encodeURIComponent(typeId)}`);
      xhr.setRequestHeader('Authorization', 'Bearer ' + session.access);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
      xhr.onerror = () => fail(0, '');
      xhr.onabort = () => fail(0, '', { aborted: true });
      xhr.onload = async () => {
        try { context.check(); signal.throwIfAborted(); } catch { fail(0, '', { aborted: true }); return; }
        if (xhr.status === 401 && retry) { // access мог истечь: фоновый запрос его обновит, и один повтор
          await api('/auth/me', { quiet: true }).catch(() => {});
          go(false); return;
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(); else fail(xhr.status, xhr.responseText);
      };
      const fd = new FormData(); fd.append('file', file, file.name);
      xhr.send(fd);
    };
    signal.addEventListener('abort', stop, { once: true });
    go(true);
  }).finally(() => signal.removeEventListener('abort', stop));
  return { promise, abort: () => abort.abort(), context };
}

async function download(productId, a) {
  const t = await api(`/products/${productId}/attachments/${a.id}/download-ticket`, { method: 'POST' });
  const link = document.createElement('a');
  link.href = PREFIX + (t.url || `/api/products/${productId}/attachments/${a.id}/file?t=${t.ticket}`);
  link.download = a.originalName || '';
  document.body.append(link); link.click(); link.remove();
}

export function productAttachmentsBlock(r, { open = false } = {}) {
  const inner = h('div', null, busyBlock('вложения изделия', { retry: load }));
  const root = section({ title: 'Вложения', tone: 'who', count: '…', body: inner, open });
  const setCount = (el, n) => { const b = el?.querySelector(':scope > summary .k-sec-n'); if (b) b.textContent = String(n); };
  const up = new Map(); // typeId -> [{ name, pct, abort }] — загрузки в процессе
  const bodies = new Map(); // typeId -> контейнер таблицы
  let types = [], files = [];

  const rowsOf = (typeId) => {
    const done = files.filter((f) => f.typeId === typeId).map((f) => ({ cells: [
      h('span', { class: 'clip', title: f.originalName }, f.originalName), { v: sizeText(f.size), cls: 'num right' }, dateText(f.uploadedAt), f.uploadedByName || '',
      actions(
        button({ label: 'Скачать', size: 'S', kind: 'ghost', onClick: async (e) => { const b = e.currentTarget; b.classList.add('is-busy'); try { await download(r.id, f); } catch (er) { toastError(er); } finally { b.classList.remove('is-busy'); } } }),
        session.isAdmin ? button({ label: 'Убрать', size: 'S', kind: 'ghost', onClick: () => remove(f) }) : null)] }));
    const going = (up.get(typeId) || []).map((u) => (u.error
      ? { cells: [h('span', { class: 'clip', title: u.name }, u.name), { v: u.size, cls: 'num right' }, u.error, '',
        actions(button({ label: 'Повторить', size: 'S', onClick: () => run(typeId, u) }), button({ label: 'Убрать', size: 'S', kind: 'ghost', onClick: () => dismiss(typeId, u) }))] }
      : { cells: [
        h('span', { class: 'clip', title: u.name }, u.name), { v: u.size, cls: 'num right' }, u.pct >= 100 ? 'Сохраняю…' : `Загружено ${u.pct} %`, '',
        button({ label: 'Отмена', size: 'S', kind: 'ghost', onClick: () => u.abort() })] }));
    return [...going, ...done];
  };

  const paintType = (typeId) => {
    const box = bodies.get(typeId);
    if (!box) return;
    const rows = rowsOf(typeId);
    setCount(box.closest('details'), files.filter((f) => f.typeId === typeId).length);
    setCount(root, files.length);
    // пустой вид — одна строка, без большой плашки «Файлов нет» (аудит панелей 2026-11-06)
    box.replaceChildren(rows.length ? table({
      label: 'Файлы вида', cls: open ? 'k-card-rows' : undefined, rows,
      columns: [{ label: 'Файл' }, { label: 'Размер', num: true }, { label: 'Загружен', hide: true }, { label: 'Кто', hide: true }, { label: '' }],
    }) : h('p', { class: 'muted small' }, canUpload() ? 'Файлов нет — перетащите сюда или нажмите «Загрузить файл».' : 'Файлов нет'));
  };

  async function remove(f) {
    if (!(await confirmDlg('Убрать файл?', f.originalName, { okText: 'Убрать' }))) return;
    try { await api(`/products/${r.id}/attachments/${f.id}`, { method: 'DELETE' }); files = files.filter((x) => x.id !== f.id); paintType(f.typeId); toast('Файл убран'); } catch (e) { toastError(e); }
  }

  const dismiss = (typeId, u) => { const q = up.get(typeId) || []; q.splice(q.indexOf(u), 1); paintType(typeId); };

  /** Один файл: загрузка; при отказе строка остаётся с причиной и «Повторить». */
  async function run(typeId, u) {
    try { u.context.check(); } catch { dismiss(typeId, u); return; }
    u.error = ''; u.pct = 0; paintType(typeId);
    const s = sendFile(r.id, typeId, u.file, u.context, (a, b) => { const p = Math.min(100, Math.round(a * 100 / b)); if (p !== u.pct) { u.pct = p; paintType(typeId); } });
    u.abort = s.abort;
    try {
      await s.promise;
      s.context.check();
      toast(`Файл «${u.name}» загружен`);
      dismiss(typeId, u);
    } catch (e) {
      if (e.aborted || e.sessionCancelled) dismiss(typeId, u); else { u.error = e.message; paintType(typeId); return; }
    }
    try { u.context.check(); files = (await api(`/products/${r.id}/attachments`)).items || []; } catch { /* список обновится при следующем открытии */ }
    paintType(typeId);
  }

  async function sendAll(typeId, list) {
    const context = captureRequestSession('POST');
    const q = up.get(typeId) || []; up.set(typeId, q);
    const items = list.map((file) => ({ file, context, name: file.name, size: sizeText(file.size), pct: 0, error: '', abort: () => {} }));
    q.push(...items); paintType(typeId);
    for (const u of items) if (q.includes(u)) await run(typeId, u);
  }

  /** Перетащить файлы на карточку вида или вставить Ctrl+V (как photoDrop); вставка — туда, где курсор или фокус. */
  function wireDrop(node, send) {
    node.addEventListener('dragover', (e) => { e.preventDefault(); node.classList.add('k-over'); });
    node.addEventListener('dragleave', () => node.classList.remove('k-over'));
    node.addEventListener('drop', (e) => { e.preventDefault(); node.classList.remove('k-over'); const l = [...(e.dataTransfer?.files || [])]; if (l.length) send(l); });
    const onPaste = (e) => {
      if (!document.contains(node)) { document.removeEventListener('paste', onPaste); return; }
      if (!node.offsetParent || !(node.matches(':hover') || node.contains(document.activeElement))) return;
      const l = [...(e.clipboardData?.items || [])].filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
      if (!l.length) return;
      e.preventDefault(); send(l);
    };
    document.addEventListener('paste', onPaste);
  }

  const typeCard = (t) => {
    const box = h('div');
    bodies.set(t.id, box);
    const node = section({ title: t.name, tone: 'who', count: files.filter((f) => f.typeId === t.id).length, body: [box,
      t.formats ? h('p', { class: 'hint' }, 'Форматы: ' + t.formats) : null,
      canUpload() ? actions(fileButton({ label: 'Загрузить файлы', multiple: true, onFiles: (fs) => sendAll(t.id, fs) })) : null] });
    if (canUpload()) wireDrop(node, (l) => sendAll(t.id, l));
    paintType(t.id);
    return node;
  };

  async function load() {
    inner.replaceChildren(busyBlock('вложения изделия', { retry: load }));
    try {
      const [tr, fr] = await Promise.all([api('/dicts/attachmentTypes'), api(`/products/${r.id}/attachments`)]);
      types = (tr.items || tr).filter((t) => t && t.name).map((t) => ({ id: String(t.id || t._id), name: t.name, formats: t.formats || '', order: Number(t.order) || 0 }))
        .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ru'));
      files = fr.items || [];
    } catch (e) {
      inner.replaceChildren(failBlock(e, load, { text: 'Вложения изделия не загрузились' }));
      return;
    }
    bodies.clear();
    setCount(root, files.length);
    inner.replaceChildren(types.length
      ? stack(...types.map(typeCard)) // категории колонкой с зазором (слипались, 2026-11-06)
      : empty({ title: 'Виды вложений не заведены', hint: 'Администратор добавляет их в справочнике «Виды вложений».' }));
  }
  load();
  return root;
}
