import { spawnSync } from 'node:child_process';
import { areaOf, buildIndex, isAreaFile, scan } from './areas.mjs';
import { atlasCodeHashes, readAtlasCodeReviews } from './atlas-code.mjs';

const mapStatusText = {
  current: 'сверка карты совпадает с кодом',
  changed: 'код отличается от отметки сверки карты',
  missing: 'сверка карты ещё не отмечена',
  outside: 'отметки карты для участка нет',
};

function lastChanges(root, index) {
  const result = spawnSync('git', [
    '--no-optional-locks', 'log', '--format=%x00%H%x00%cI', '--name-only', '--no-renames', '-z',
    '--first-parent', '--diff-merges=first-parent', '--no-ext-diff', '--no-textconv', 'HEAD', '--', 'backend', 'tools',
  ], {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  });
  if (result.status !== 0) throw new Error(result.error?.message || result.stderr.trim() || 'не удалось прочитать историю Git');

  const latest = new Map();
  // Git отделяет пути нулём. Дополнительный ноль из --format отделяет записи коммитов.
  for (const record of result.stdout.split('\0\0')) {
    const [commit, date, ...files] = record.replace(/^\0/, '').split('\0');
    if (files.length) files[0] = files[0].replace(/^\n/, '');
    for (const file of files) {
      if (!isAreaFile(file)) continue;
      const id = areaOf(file, index);
      if (!id) continue;
      if (!latest.has(id)) latest.set(id, { commit, date, files: [] });
      const change = latest.get(id);
      if (change.commit === commit) change.files.push(file);
    }
  }
  return latest;
}

export function readAreaGate(root, nodes) {
  const index = buildIndex(nodes);
  const areas = scan(nodes, { root }).areas;
  const changes = lastChanges(root, index);
  const hashes = atlasCodeHashes(root, nodes.filter(node => !node.plan && node.code?.length));
  const reviews = readAtlasCodeReviews(root);
  return areas.map(area => {
    let mapStatus = 'outside';
    if (Object.hasOwn(hashes, area.id)) {
      if (!Object.hasOwn(reviews, area.id)) mapStatus = 'missing';
      else mapStatus = hashes[area.id] === reviews[area.id] ? 'current' : 'changed';
    }
    return { ...area, mapStatus, change: changes.get(area.id) ?? null };
  });
}

export function formatAreaGate(areas, id) {
  const lines = [
    'Журнал сверки карты по локальным файлам и истории HEAD.',
    'Результаты тестов и визуальной приёмки хранятся в отчётах задач.',
  ];
  if (id && id !== 'next' && !areas.some(area => area.id === id)) {
    return { code: 1, lines: [`Участок «${id}» не найден. Список участков — dc gate.`] };
  }
  let shown = areas;
  if (id === 'next') {
    shown = [...areas.filter(area => area.mapStatus === 'changed'), ...areas.filter(area => area.mapStatus === 'missing')];
    if (!shown.length) lines.push('По отметкам карты сейчас нет действий.');
  } else if (id) shown = areas.filter(area => area.id === id);

  for (const area of shown) {
    const change = area.change
      ? `${area.change.commit.slice(0, 12)} · ${area.change.date}`
      : 'без изменений в истории HEAD';
    lines.push(`${area.id} · файлов ${area.n} · ${change} · ${mapStatusText[area.mapStatus]}`);
    if (id === area.id) {
      for (const file of area.change?.files ?? []) lines.push('  ' + file);
      if (area.mapStatus !== 'outside') lines.push(`Описание и входы — dc atlas ${area.id}.`);
    }
  }
  return { code: 0, lines };
}
