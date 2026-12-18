import { captureRequestSession } from '../../core/api.js';
import { h } from '../../core/dom.js';
import { button } from '../../ui/kit/buttons.js';
import { toastError } from '../../ui/kit/toast.js';
import { downloadOfferZip } from '../offer-pack.js';

// Запоминаем только номер и id. Галочка в шапке относится к видимым строкам.
export function offerSelection({ loadRows, path, repaint }) {
  const { check } = captureRequestSession('GET');
  const numbers = new Map();
  let total = 0, query, job, progress;
  const changed = () => new Error('Список КП изменился. Обновите страницу и повторите выбор.');

  async function run(label, action) {
    if (job || !query) return;
    const controller = new AbortController();
    job = controller;
    progress = label;
    repaint();
    try {
      check();
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) toastError(error, label);
    } finally {
      if (job === controller) { job = null; repaint(); }
    }
  }

  async function selectAll(signal, picked, rows) {
    const expected = total;
    const filters = query;
    const result = new Map();
    function add(items) {
      for (const row of items) {
        if (!row.id || !row.number || result.has(row.id)) throw changed();
        result.set(row.id, row.number);
      }
    }
    if (rows.length === expected) add(rows);
    else for (let page = 1; result.size < expected; page++) {
      const response = await loadRows(path, { query: { ...filters, page, limit: 100 }, signal });
      signal.throwIfAborted();
      check();
      if (response.total !== expected || !response.items.length) throw changed();
      add(response.items);
    }
    if (total !== expected || result.size !== expected || rows.some(r => !result.has(r.id))) throw changed();
    picked.clear();
    for (const [id, number] of result) { picked.add(id); numbers.set(id, number); }
  }

  return {
    get busy() { return !!job || !query; },
    reset() {
      job?.abort();
      job = null;
      query = null;
      numbers.clear();
    },
    receive(count, filters) { total = count; query = filters; },
    paint(bar, picked, rows) {
      bar.hidden = !query || (!total && !picked.size);
      if (bar.hidden) return;
      for (const id of numbers.keys()) if (!picked.has(id)) numbers.delete(id);
      for (const row of rows) if (picked.has(row.id)) numbers.set(row.id, row.number);
      const status = h('span', { role: 'status' }, job ? progress : 'Выбрано: ' + picked.size);
      const download = signal => downloadOfferZip([...picked].map(id => ({ id, number: numbers.get(id) })), {
        signal, onProgress(done, count) {
          if (signal.aborted) return;
          progress = 'Сборка PDF · ' + done + ' из ' + count;
          status.textContent = progress;
        },
      });
      bar.replaceChildren(
        button({ label: 'Выбрать все · ' + total, size: 'S', title: 'Все КП по фильтру со всех страниц',
          disabled: !!job || !total, onClick: () => run('Выбор всех КП', signal => selectAll(signal, picked, rows)) }),
        status,
        button({ label: 'Скачать ZIP' + (picked.size ? ' · ' + picked.size : ''), size: 'S', kind: 'primary',
          disabled: !!job || !picked.size, onClick: () => run('Скачивание ZIP', download) }),
        button({ label: job ? 'Отменить' : 'Снять выбор', size: 'S', kind: 'ghost', disabled: !job && !picked.size,
          onClick: () => { if (job) job.abort(); else { picked.clear(); repaint(); } } }),
      );
    },
  };
}
