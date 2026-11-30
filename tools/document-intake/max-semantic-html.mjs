import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const reasons = {
  missing: 'Файл не сопоставлен',
  nearby: 'Соседнее сообщение',
  correction: 'Исправление или замена',
  pending: 'Ожидает проверки моделью',
};
const sourceTypes = { caption:'Подпись к файлу', reply:'Ответ на файл', nearby:'Соседнее сообщение', message:'Сообщение из истории' };
function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}

function rowReasons(row) {
  const result=[];
  if (!row.topic) result.push('pending');
  if (!row.hash) result.push('missing');
  if (row.kind==='nearby') result.push('nearby');
  if (row.topic==='исправление') result.push('correction');
  return result;
}

const filtering = `
const group=document.getElementById('group'), reason=document.getElementById('reason'), rows=[...document.querySelectorAll('tbody tr')];
function update(){
  let count=0;
  for(const row of rows){
    row.hidden=(group.value && group.value!==row.dataset.group) || (reason.value && !row.dataset.reasons.split(' ').includes(reason.value));
    if(!row.hidden) count++;
  }
  document.getElementById('count').textContent='Показано записей: '+count;
}
group.addEventListener('change',update);
reason.addEventListener('change',update);
update();`;

export async function writeMaxAuditHtml(root, report) {
  if (!Array.isArray(report?.rows)) throw Error('Отчёт проверки переписки MAX не прочитан.');
  const pending=report.rows.filter(r=>r.review || !r.topic);
  const groups=[...new Set(pending.map(r=>r.group))];
  const warning=report.warnings?.length ? '<ul>'+report.warnings.map(x=>'<li>'+escape(x)+'</li>').join('')+'</ul>' : '';
  const rows=pending.map(row=>{
    const why=rowReasons(row);
    const linkedName=row.hash ? (row.file || row.quote || '') : '';
    const fileLabel = row.kind==='nearby' ? 'Файл рядом' : 'Сопоставленный файл';
    const file=linkedName ? '<strong>'+fileLabel+'</strong><br>'+escape(linkedName) : '<strong>Требует сопоставления</strong>'+(row.file?'<br>'+escape(row.file):'');
    return '<tr data-group="'+escape(row.group)+'" data-reasons="'+why.join(' ')+'"><td>'+escape(row.group)+'</td><td>'+
      why.map(code=>escape(reasons[code])).join('<br>')+'</td><td><small>'+escape(sourceTypes[row.kind] || row.kind)+' · '+escape(row.topic || 'Тема не определена')+'</small><p>'+
      escape(row.text)+'</p>'+(row.quote?'<small>Цитата из сообщения</small><p>'+escape(row.quote)+'</p>':'')+'</td><td>'+file+'</td></tr>';
  }).join('');
  const digest = createHash('sha256').update(filtering).digest('base64');
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${digest}'; base-uri 'none'; form-action 'none'">
<title>Сверка переписки MAX</title><style>
:root{color-scheme:light}*{box-sizing:border-box}body{margin:0 auto;max-width:1400px;padding:28px;font:15px/1.5 'Segoe UI',sans-serif;color:#21372e;background:#f6f8f6}h1{margin:0 0 8px;font-size:28px}h2{font-size:19px;margin:24px 0 8px}p{margin:4px 0}header,section{background:white;border:1px solid #cedbd4;border-radius:10px;padding:20px;margin-bottom:16px}ul{padding-left:19px;color:#63431a}label{display:inline-flex;flex-direction:column;gap:4px;margin:0 12px 12px 0}select{padding:6px;max-width:100%;font:inherit}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:9px;vertical-align:top;border-bottom:1px solid #dce4de}th{background:#edf3ef}td p{white-space:pre-wrap;overflow-wrap:anywhere}td{overflow-wrap:anywhere}th:first-child{width:16%}th:nth-child(2){width:17%}th:last-child{width:27%}small{color:#485b52}tr[hidden]{display:none}.table{overflow-x:auto}@media (max-width:760px){body{padding:8px}table{min-width:740px}}
</style></head><body><header><h1>Сверка переписки MAX</h1><p>Снимок на ${escape(new Date(report.createdAt).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'}))} МСК. Проверено записей: <b>${escape(report.checked)} из ${escape(report.total)}</b>. Для сверки: <b>${pending.length}</b>.</p>
<p>Сведения относятся к сохранённой переписке. Отметку «Оплачено» следует сверить с платёжным документом.</p>${warning}</header>
<section><h2>Записи для сверки</h2><label>Группа<select id="group"><option value="">Обе группы</option>${groups.map(g=>'<option value="'+escape(g)+'">'+escape(g)+'</option>').join('')}</select></label><label>Причина<select id="reason"><option value="">Все причины</option>${Object.entries(reasons).map(([k,v])=>'<option value="'+k+'">'+escape(v)+'</option>').join('')}</select></label>
<p id="count" role="status">Показано записей: ${pending.length}</p><div class="table"><table><thead><tr><th>Группа</th><th>Причина сверки</th><th>Исходный текст</th><th>Связь со счётом</th></tr></thead><tbody>${rows}</tbody></table></div></section><script>${filtering}</script></body></html>`;
  const target = path.join(root,'Сверка переписки MAX.html');
  const temp=path.join(root,'.max-semantic-'+randomUUID()+'.tmp');
  try { await fs.writeFile(temp,html,{flag:'wx',mode:0o600}); await fs.rename(temp,target); }
  finally { await fs.rm(temp,{force:true}); }
  return target;
}
