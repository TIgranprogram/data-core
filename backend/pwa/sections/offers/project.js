import { api, apiBlob, apiFile, captureRequestSession } from '../../core/api.js';
import { uploadProject } from './project-upload.js';
import { allowed } from './project-entry.js';
import { h } from '../../core/dom.js';
import { date, dateTime, money } from '../../core/format.js';
import { patch } from '../../core/router.js';
import { actions, badge, button, clamp, confirmDlg, errText, fileButton, hint, link, openPdfPreview, readonlyGroup, row, searchBox, section, segmented, stack, toast, toastError } from '../../ui/kit/index.js';
import { screenCard } from '../../ui/kit/screens/card.js';
import { positionsTable } from '../../ui/kit/screens/blocks.js';
import { amountOf, canDownloadIssuedZip, canIssue, estimatedPrice, projectReview } from './project-model.js';
import { savedTemplate } from './project-template.js';
import { projectImage } from './project-line.js';
import { firmName, projectForm, totals } from './project-form.js';

const root = '/offers/projects';
const path = p => root + '/' + p.id;
const show = id => patch({ of: 'offerproject', open: id, new: undefined, fill: undefined });

const editable = p => !p.list && !p.issued && allowed();

async function get(id) {
  if (!allowed()) throw new Error('Для проектов КП нужны права менеджера и доступ к суммам.');
  if (id === 'list') return { id, list: true, items: (await api(root)).items };
  if (!/^[\da-f]{24}$/i.test(id)) throw new Error('Неверный адрес проекта КП.');
  return api(root + '/' + id);
}

function upload(open) {
  let zip;
  const docs = [];
  const files = stack(), errors = stack();
  const submit = button({ label: 'Загрузить проект', kind: 'primary', disabled: true, onClick: async () => {
    const scope = captureRequestSession('POST');
    const send = (suffix, body) => {
      scope.check();
      if (!submit.isConnected) throw new Error('Панель проекта закрыта.');
      return api(root + suffix, { method: 'POST', body, timeout: 180000 });
    };
    errors.replaceChildren();
    inputs.inert = true;
    try {
      const project = await uploadProject([zip, ...docs], send, message => { progress.textContent = message; });
      scope.check();
      if (submit.isConnected) {
        if (project.repeated) toast('Этот пакет уже загружен. Открыта сохранённая ревизия.');
        show(project.id);
      }
    } catch (e) {
      errors.replaceChildren(hint(errText(e), 'danger'));
      submit.textContent = 'Повторить загрузку';
    } finally { progress.textContent = ''; inputs.inert = false; }
  } });
  function render() {
    const chosen = [zip, ...docs].filter(Boolean);
    const error = chosen.some(file => !file.size) ? 'Выберите непустые файлы.'
      : docs.length > 10 ? 'Оставьте до 10 документов в комплекте.'
      : chosen.reduce((sum, f) => sum + f.size, 0) > 64 * 1024 * 1024 ? 'Общий размер комплекта превышает 64 МБ.' : '';
    submit.disabled = !zip || !!error;
    submit.textContent = 'Загрузить проект';
    errors.replaceChildren(...(error ? [hint(error, 'danger')] : []));
    files.replaceChildren(...chosen.map(file => row({
      title: file.name, wrap: true, action: button({ label: 'Убрать', size: 'S', onClick: () => {
        if (file === zip) zip = null;
        else docs.splice(docs.indexOf(file), 1);
        render();
      } }),
    })));
  }
  const inputs = stack(actions(
    fileButton({ label: 'Пакет Hermes · ZIP', accept: '.zip', onFile: f => { zip = f; render(); } }),
    fileButton({ label: 'Добавить оригиналы', accept: '.pdf,.docx,.xlsx', multiple: true, onFiles: fs => { docs.push(...fs); render(); } }),
  ), hint('До 10 документов PDF, DOCX и XLSX вместе с файлами внутри ZIP. Размер комплекта до 64 МБ.'), files);
  const progress = h('span', { role: 'status' });
  return section({ title: 'Новый проект или ревизия', open, body: stack(inputs, errors, actions(submit, progress)) });
}

function projectList(p) {
  if (!p.items.length) return stack(upload(true), hint('Загруженные проекты появятся здесь.'));
  const rows = stack();
  const search = searchBox({ label: 'Поиск проектов КП', placeholder: 'Название или ключ проекта', onSearch: paint });
  function paint(query) {
    const matches = p.items.filter(x => [x.title, x.projectKey].some(v => v?.toLowerCase().includes(query.toLowerCase())));
    rows.replaceChildren(...(matches.length ? matches.map(x => row({
      title: x.title, wrap: true, meta: clamp([x.projectKey, date(x.createdAt), 'Ревизия ' + x.revision, 'Позиций ' + x.lineCount].join(' · ')),
      action: button({ label: 'Открыть', size: 'S', onClick: () => show(x.id) }),
    })) : [hint('Проектов не найдено. Измените запрос или очистите поиск.')]));
  }
  paint('');
  return stack(upload(false), section({ title: 'Проекты КП', count: p.items.length, fixed: true, body: stack(search.el, rows) }));
}

function download(label, url, fallback, query) {
  return button({ label, size: 'S', onClick: async () => {
    try { await apiFile(url, { fallback, query }); }
    catch (e) { toastError(e, 'скачать файл'); }
  } });
}

function exportsFor(p) {
  const query = { version: p.version };
  return section({ title: 'Для проверки', tone: 'info', fixed: true, body: stack(
    actions(download('Расчёт Excel', path(p) + '/excel', 'Расчёт.xlsx', query),
      download('Проверочный PDF', path(p) + '/pdf', 'Проверка.pdf', query)),
    hint('Внутренние файлы могут содержать исходные цены и наценки.'),
  ) });
}

function allFiles(p) {
  return actions(download('Скачать все КП', path(p) + '/zip', (p.issued ? 'КП' : 'Образцы КП') + '.zip', { version: p.version }),
    hint((p.issued ? 'ZIP' : 'ZIP образцов для проверки') + ' · PDF и Excel на каждую фирму'));
}

function approval(p, firm, name, ctx) {
  if (firm.approved) return hint(['Цены согласованы', firm.approval?.username, dateTime(firm.approval?.at)].filter(Boolean).join(' · '));
  if (!p.ready) return null;
  if (!firm.canApprove) return hint('Цены должен согласовать представитель фирмы с правом согласования.');
  const errors = stack();
  const submit = button({ label: 'Согласовать цены', size: 'S', onClick: async () => {
    if (!await confirmDlg('Согласовать цены для «' + name + '»?', 'Сумма КП ' + money(firm.total) +
      '. Версия проекта ' + p.version + '. После изменения проекта потребуется новое согласование.', { okText: 'Согласовать' })) return;
    if (!submit.isConnected) return;
    try {
      await ctx.run(async () => {
        const fresh = await api(path(p) + '/approve/' + firm.companyId, { method: 'POST', body: { version: p.version } });
        if (submit.isConnected) await ctx.setRow(fresh);
      });
    } catch (e) {
      errors.replaceChildren(hint(errText(e), 'danger'), button({ label: 'Проверить состояние проекта', onClick: ctx.reload }));
    }
  } });
  return stack(actions(submit), errors);
}

function previews(p, ctx) {
  if (!p.companies.length) return hint('Чтобы проверить вид КП для заказчика, выберите фирму и сохраните проект.');
  return section({ title: 'КП по фирмам', count: p.companies.length, fixed: true, body: stack(
    allFiles(p),
    ...p.companies.map(f => {
      const name = firmName(p, f.companyId);
      const query = { version: p.version, companyId: f.companyId };
      return row({ title: name, wrap: true, side: money(f.total),
        meta: f.approved ? badge('Согласовано', 'ok') : badge(p.ready ? 'На согласование' : 'Для проверки', 'warn'),
        below: stack(actions(
          button({ label: 'Посмотреть PDF', size: 'S', onClick: () => openPdfPreview({
            title: 'Образец · ' + name, load: () => apiBlob(path(p) + '/preview-pdf', { query, fallback: 'Образец.pdf' }),
          }) }),
          download('Образец Excel', path(p) + '/preview-excel', 'Образец.xlsx', query),
          download('Образец PDF', path(p) + '/preview-pdf', 'Образец.pdf', query),
        ), approval(p, f, name, ctx), savedTemplate(f, name, ctx)),
      });
    }),
  ) });
}

function issuedPack(p) {
  return section({ title: 'КП для заказчика', fixed: true, count: p.issued.items.length, body: [
    canDownloadIssuedZip(p) ? allFiles(p) : null,
    ...p.issued.items.map(item => row({
      title: item.number, wrap: true, meta: firmName(p, item.companyId),
      action: actions(
        button({ label: 'Карточка КП', size: 'S', onClick: () => patch({ of: undefined, open: item.id, fill: undefined }, { kind: 'card' }) }),
        p.companies.find(f => f.companyId === item.companyId)?.template
          ? download('PDF', path(p) + '/client-pdf', item.number + '.pdf', { companyId: item.companyId, version: p.version })
          : download('PDF', '/offers/' + item.id + '/pdf', item.number + '.pdf'),
        item.companyId ? download('Excel', path(p) + '/client-excel', item.number + '.xlsx', { companyId: item.companyId, version: p.version }) : null,
      ),
    }))],
  });
}

function issue(p, ctx) {
  const explanation = stack();
  const submit = button({ label: 'Создать КП', kind: 'primary', onClick: async () => {
    if (!await confirmDlg('Создать КП по проекту?', 'Будет создано черновиков по числу фирм — ' + p.companies.length +
      '. Проект станет доступен только для чтения. Отправки заказчику не будет.', { okText: 'Создать' })) return;
    if (!submit.isConnected) return;
    try {
      await ctx.run(async () => {
        const saved = await api(path(p) + '/issue', { method: 'POST', body: { version: p.version }, timeout: 180000 });
        if (submit.isConnected) await ctx.setRow(saved);
      });
    } catch (e) {
      explanation.replaceChildren(hint(errText(e), 'danger'), button({ label: 'Проверить состояние проекта', onClick: ctx.reload }));
    }
  } });
  return stack(actions(submit, button({ label: 'Изменить проект', onClick: () => ctx.edit() })), explanation);
}

function detail(p, line, index, ctx) {
  return stack(actions(projectImage(p, index), hint(clamp('Строка ' + (index + 1) + ' · ' + line.sourceKey))),
    readonlyGroup({ rows: [
      ['Позиция', line.name], ['Характеристики', line.description], [line.productId ? 'Артикул' : 'Код из пакета', line.article || 'Не указан'],
      ['Количество', line.quantity + ' ' + line.unit],
      ['Базовая цена', line.basePrice == null ? 'Нет цены' : money(line.basePrice)], ['Наценка', (line.markupPct ?? 0) + ' %'],
      ...p.companies.map(f => {
        const value = amountOf(line, f.markupPct);
        return [firmName(p, f.companyId), value && money(value.price) + ' × ' + String(line.quantity).replace('.', ',') + ' = ' + money(value.sum)];
      }),
      ['Источник цены', line.priceSource], ['Ссылка', line.priceUrl], ['Замечание', line.review],
      ['Проверка', line.issues.join(' · ')],
    ] }),
    editable(p) ? actions(button({ label: 'Изменить строку', size: 'S', onClick: () => ctx.edit({ focusKey: line.sourceKey }) })) : null);
}

function positions(p, ctx) {
  const box = stack();
  const missing = p.lines.filter(l => l.issues.length).length;
  function paint(filter) {
    const rows = p.lines.flatMap((line, i) => {
      if (filter === 'issues' && !line.issues.length) return [];
      const value = amountOf(line);
      const note = line.productId ? line.article : line.article ? 'Проверить · ' + line.article : 'Без кода';
      const estimate = !p.issued && estimatedPrice(line);
      const cells = [clamp(line.sourceNo), h('div', null, clamp(line.name, { lines: 2 }),
        hint(clamp(note, { lines: 2 }), line.productId ? undefined : 'warn')),
      h('div', null, String(line.quantity).replace('.', ','), clamp(line.unit)),
      h('div', null, value ? money(value.sum) : '—', h('div', null,
        estimate ? badge('Цена по аналогу', 'warn') : line.issues.length ? badge('Уточнить', 'warn') : badge('Готово', 'ok')))];
      return [{ cells: estimate ? cells.map(v => ({ v, cls: 'g-note-warn' })) : cells,
      expand: () => detail(p, line, i, ctx) }];
    });
    box.replaceChildren(positionsTable({ label: 'Позиции проекта до наценки фирмы',
      columns: [{ label: '№' }, { label: 'Позиция', wrap: true }, { label: 'Кол-во' },
        { label: 'Сумма и проверка', num: true, money: true }],
      groups: [{ rows }],
    }));
  }
  paint('all');
  return stack(missing ? segmented({ label: 'Позиции проекта', fit: true, onChange: paint,
    items: [{ key: 'all', label: 'Все · ' + p.lines.length }, { key: 'issues', label: 'Уточнить · ' + missing }] }).el : null, box, hint('Суммы строк показаны до дополнительной наценки фирмы.'));
}

function view(p, ctx) {
  if (p.list) return projectList(p);
  return stack(
    p.issued ? issuedPack(p) : canIssue(p) ? issue(p, ctx) : p.ready ? hint('Для создания КП согласуйте цены каждой фирмы.', 'warn')
      : hint(p.issues.join(' · ') || 'Проверьте отмеченные позиции перед созданием КП.', 'warn'),
    totals(p, p.lines, p.companies), p.issued ? null : previews(p, ctx), exportsFor(p),
    section({ title: 'Документы проекта', count: p.documents.length + 1, body: [
      row({ title: 'Исходный пакет Hermes', action: download('Скачать ZIP', path(p) + '/original', 'Проект.zip') }),
      ...p.documents.map(doc => row({ title: doc.name, wrap: true, action: download('Скачать', path(p) + '/documents/' + doc.index, doc.name) })),
    ] }),
    positions(p, ctx));
}

export const offerProject = {
  id: 'offerproject', title: 'Проекты КП', canEdit: allowed, get,
  card: { ...screenCard({
    title: p => p.list ? 'Проекты КП' : p.title,
    sub: p => p.list ? 'Комплекты проекта и позиции Hermes' : [link({ label: 'Все проекты', onClick: () => show('list') }), ' · ' + (p.customer || 'Заказчик не указан')],
    side: p => p.list ? [] : ['Ревизия ' + p.revision, badge(p.issued ? 'КП созданы' : canIssue(p) ? 'Готово' : p.ready ? 'На согласование' : 'Для проверки', p.issued || canIssue(p) ? 'ok' : 'warn')],
    noHistory: true, facts: () => [], body: view,
  }), editable: p => editable(p) && !canIssue(p), editLabel: 'Изменить проект', editTitle: p => p.title, editSub: () => 'Изменение проекта' },
  form: {
    editable, build: projectForm, toBody: values => values,
    update: (id, body) => api(root + '/' + id, { method: 'PATCH', body }),
    writeOutcomeReview: (record, sent) => ({ read: get, ...projectReview(record, sent) }),
    readAfterUnconfirmed: get,
  },
};
