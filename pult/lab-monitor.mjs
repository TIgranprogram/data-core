import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function labHealth({active, latest, commit, observer, observerTimer, timer}, now = Date.now()) {
  const age = now - Date.parse(latest?.date);
  const stale = !(age >= 0 && age < 16 * 3600000);
  const detail = latest ? 'Последний отчёт ' + new Date(latest.date).toLocaleString('ru-RU') +
    ' · ' + latest.commit?.slice(0,8) + ' · ошибок ' + latest.red : 'Отчётов пока нет';
  const show = (level, label) => ({level, label: 'Ноутбук · ' + label, detail});
  if (timer !== 'active') return show('bad', 'расписание отключено');
  if (['active','activating'].includes(active)) return show('warn', 'идёт проверка');
  if (stale) return show('bad', 'нет свежего отчёта');
  if (active === 'failed' || latest.red > 0) return show('bad', 'проверка с ошибками');
  if (observerTimer !== 'active' || observer === 'failed') return show('bad', 'сбой наблюдателя');
  if (active !== 'inactive' || latest.quick !== false || latest.red !== 0 || !commit || latest.commit !== commit) return show('warn', 'нужен полный прогон');
  return show('ok', 'проверки пройдены');
}

// Опрос в фоне, один запрос на все окна Пульта.
export function labMonitor(root, logDir, run = execFile) {
  const file = path.join(logDir, 'laptop-lab.json');
  let next = 0, pending = false, result;
  return () => {
    if (!fs.existsSync(file)) return undefined;
    if (!pending && Date.now() >= next) {
      pending = true;
      run(process.execPath, [path.join(root,'tools','laptop-lab.mjs'), 'probe'], {
        cwd:root, windowsHide:true, timeout:30000, env:{...process.env, DC_LAB_CONFIG:file}
      }, (error, out) => {
        pending = false;
        next = Date.now() + 120000;
        try {
          if (!error) { result = labHealth(JSON.parse(out)); return; }
        } catch {}
        result = {level:'warn',label:'Ноутбук · нет связи',detail:'Откройте «Состояние тестов на ноутбуке» для диагностики'};
      });
    }
    return result || {level:'',label:'Ноутбук · подключение'};
  };
}
