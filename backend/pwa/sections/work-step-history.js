import { api, session } from '../core/api.js';
import { current, patch } from '../core/router.js';
import { button, confirmDlg, hint, section, stack, toast } from '../ui/kit/index.js';
import { day, dmy, steps } from './work-schedule-shared.js';

function history(r, editable, hasInputChanges) {
  const bar = r.bar, base = '/orderline-plans/' + bar.planId + '/steps/' + bar.stepId;
  const rows = stack(), footer = stack();
  const names = new Map([...r.people, ...(r.eligible || [])].map(p => [String(p.id), p.name]));
  const person = id => id ? names.get(String(id)) || 'Прежний сотрудник' : 'Не назначен';
  const dates = s => [dmy(s.start) + ' – ' + dmy(s.end), s.automatic ? 'по маршруту' : ''].filter(Boolean).join(', ');
  let restoring = false;
  const restore = async e => {
    if (restoring) return;
    if (hasInputChanges?.()) { footer.replaceChildren(hint('Сначала сохраните или отмените изменения формы.')); return; }
    restoring = true;
    try {
      if (!await confirmDlg('Вернуть значения шага?', 'Будут восстановлены поля, изменённые этим переносом.', { okText:'Вернуть' })) return;
      await api(base, { method:'PATCH', body:{ rev:bar.rev, restoreFrom:e.id } });
      steps.delete(String(bar.stepId));
      if (current().params.open === String(bar.stepId) && current().params.of === 'wsstep') patch({ of:undefined, open:undefined });
      window.dispatchEvent(new Event('data-changed'));
      toast('Прежние значения шага восстановлены');
    } catch (err) {
      if (err.status === 409) steps.delete(String(bar.stepId));
      footer.replaceChildren(hint(err.status === 409 ? 'План изменился. Откройте шаг заново.' : 'Не удалось вернуть значения. ' + err.message));
    } finally { restoring = false; }
  };
  const append = e => {
    const changes = [];
    if (e.before && e.after) {
      if (e.fields.includes('dates')) changes.push('Срок: ' + dates(e.before) + ' → ' + dates(e.after));
      if (e.fields.includes('assigneeId')) changes.push('Исполнитель: ' + person(e.before.assigneeId) + ' → ' + person(e.after.assigneeId));
    } else if (e.after) {
      changes.push('После переноса: ' + dates(e.after) + ', ' + person(e.after.assigneeId) + '. Прежние значения неизвестны.');
    }
    const author = (e.author || 'Автор не указан') + ' · ' + new Date(e.at).toLocaleString('ru-RU');
    rows.append(stack(hint(author), ...changes.map(t => hint(t)),
      ...(editable && e.before && e.fields.length ? [button({ label:'Вернуть прежние значения', size:'S', onClick:() => restore(e) })] : [])));
  };
  const load = async before => {
    footer.replaceChildren(hint('Загрузка истории…'));
    try {
      const result = await api(base+'/history', { query:before ? { before } : {} });
      result.items.forEach(append);
      footer.replaceChildren(...(result.next ? [button({ label:'Ещё записи', size:'S', onClick:() => load(result.next) })]
        : !before && !result.items.length ? [hint('Переносов пока нет.')] : []));
    } catch (err) {
      footer.replaceChildren(hint('Не удалось загрузить историю. '+err.message), button({ label:'Повторить', size:'S', onClick:() => load(before) }));
    }
  };
  void load();
  return section({ title:'История переносов', open:true, body:[rows,footer] });
}

export const readonlyStepHistory = r => history(r, false);
export function stepHistoryField(r) {
  let form;
  const dirty = () => form && (String(form.get('assigneeId') || '') !== String(r.bar.assigneeId || '') ||
    form.get('start') !== day(r.bar.start) || form.get('end') !== day(r.bar.end));
  return { key:'_history', type:'widget', label:'', wide:true, mount:api => { form = api; },
    widget:() => ({ el:history(r, !!session.canEdit, dirty), value:'' }) };
}
