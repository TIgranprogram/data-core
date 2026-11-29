import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

export const matrixCases = [390, 1024, 1600].flatMap(width =>
  ['light', 'dark'].map(theme => ({ width, height: 900, theme, key: width + '-' + theme })));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

/** HEAD и содержимое локальных изменений, влияющих на сборку или снимок. */
export async function matrixVersion(root) {
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  const baseCommit = git(['rev-parse', 'HEAD']).trim();
  const sources = ['backend', 'tools/look.mjs', 'tools/isolated-test-app.mjs', 'tools/browser-path.mjs', 'tools/design-checks'];
  const tracked = git(['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--', ...sources]);
  const added = git(['ls-files', '-z', '--others', '--exclude-standard', '--', ...sources]);
  const files = [...new Set((tracked + added).split('\0').filter(Boolean))].sort();
  const fingerprint = createHash('sha256').update(baseCommit);
  for (const file of files) {
    const contents = await fs.readFile(path.join(root, file)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    fingerprint.update('\0' + file + '\0' + (contents ? digest(contents) : 'deleted'));
  }
  return { baseCommit, workingTree: files.length ? 'modified' : 'clean', sourceFingerprint: fingerprint.digest('hex') };
}

export function matrixArgs(args) {
  if (!args.length) return null;
  if (args[0] === '--matrix') {
    if (args.length === 1) return { baseline: null };
    if (args.length === 3 && args[1] === '--baseline' && args[2] && !args[2].startsWith('--')) {
      return { baseline: path.resolve(args[2]) };
    }
  }
  throw new Error('Формат: dc look "<экран>" [--matrix [--baseline <каталог прошлого прогона>]]');
}

export async function saveMatrix(capture, logs, metadata, baselineDir) {
  const { frames, browser, role } = await capture;
  assert.equal(frames.length, matrixCases.length, 'Неполная матрица снимков');
  let baseline;
  if (baselineDir) {
    baseline = JSON.parse(await fs.readFile(path.join(baselineDir, 'result.json'), 'utf8'));
    assert.ok(baseline.format === 'dc-look-matrix-v1' && baseline.hash === metadata.hash &&
      baseline.browser === browser && baseline.role === role && baseline.cases?.length === matrixCases.length,
    'Для сравнения нужен полный прошлый прогон того же экрана, роли и версии браузера');
  }
  const compare = baseline ? (await import('./compare.mjs')).comparePng : null;
  await fs.mkdir(logs, { recursive: true });
  const dir = await fs.mkdtemp(path.join(logs, 'look-matrix-'));
  try {
    const cases = [];
    for (const [index, item] of matrixCases.entries()) {
      const frame = frames[index];
      assert.equal(frame.key, item.key, 'Пропущен размер или тема');
      assert.ok(frame.png.length >= 24 && frame.png.readUInt32BE(16) === item.width && frame.png.readUInt32BE(20) === item.height,
        'Размер сохранённого PNG отличается от окна: ' + item.key);
      const png = item.key + '.png', txt = item.key + '.txt';
      const row = { ...item, actual: frame.actual, png, text: txt, sha256: digest(frame.png) };
      await fs.writeFile(path.join(dir, png), frame.png);
      await fs.writeFile(path.join(dir, txt), frame.text + '\n');
      if (baseline) {
        const previous = baseline.cases.find(old => old.key === item.key);
        assert.ok(previous?.width === item.width && previous.height === item.height && previous.theme === item.theme &&
          previous.actual === frame.actual && previous.png === png, 'В прошлом прогоне отсутствует подходящий снимок ' + item.key);
        const file = path.join(baselineDir, png);
        assert.ok((await fs.stat(file)).size <= 8 * 1024 * 1024, 'PNG превышает 8 МБ');
        const source = await fs.readFile(file);
        assert.ok(source.length >= 24 && source.readUInt32BE(16) === item.width && source.readUInt32BE(20) === item.height &&
          digest(source) === previous.sha256, 'Размер или содержимое прошлого снимка изменились: ' + item.key);
        const { diff, ...comparison } = compare(source, frame.png);
        row.comparison = comparison;
        if (diff) {
          row.comparison.diff = item.key + '-diff.png';
          await fs.writeFile(path.join(dir, row.comparison.diff), diff);
        }
      }
      cases.push(row);
    }
    const changed = cases.filter(row => row.comparison && row.comparison.status !== 'same').length;
    const result = { ...metadata, format: 'dc-look-matrix-v1', role, browser, baseline: baselineDir,
      status: baseline ? (changed ? 'changed' : 'same') : 'captured', changed, cases };
    await fs.writeFile(path.join(dir, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    return { dir, status: result.status, changed };
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
}
