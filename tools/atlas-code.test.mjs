import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { atlasCodeHashes, atlasCodeWarnings, readAtlasCodeReviews, recordAtlasCodeReview } from './atlas-code.mjs';
import { createGitFixture } from './test-support/git-fixture.mjs';

test('сверка Atlas независима по блокам, учитывает правки до коммита и не зависит от CRLF', t => {
  const { root, git, withEnv } = createGitFixture(t, 'dc-atlas-code-');
  const write = (file, text) => fs.writeFileSync(path.join(root, file), text);
  const read = () => readAtlasCodeReviews(root);
  fs.mkdirSync(path.join(root, 'suppliers'));
  fs.mkdirSync(path.join(root, 'tools'));
  write('.gitattributes', '* text=auto\n');
  write('.gitignore', 'suppliers/ignored.js\n');
  write('suppliers/code.js', 'const a = 1;\n');
  write('stock.js', 'const b = 2;\n');
  write('tools/atlas-code-reviewed.json', '{}');
  git('-c', 'core.eol=lf', 'add', '.');
  const nodes = [{ id: 'suppliers', code: ['suppliers/'] }, { id: 'stock', code: ['stock.js'] }];
  const current = () => withEnv(() => atlasCodeHashes(root, nodes));
  const record = node => withEnv(() => recordAtlasCodeReview(root, node));
  for (const node of nodes) record(node);
  const before = read();

  write('suppliers/code.js', 'const a = 1;\r\n');
  write('suppliers/ignored.js', 'ignored');
  write('atlas-data.js', '// Изменение другого блока\n');
  assert.deepEqual(current(), before);

  write('suppliers/new.js', 'const c = 3;\n');
  write('stock.js', 'const b = 4;\n');
  assert.deepEqual(atlasCodeWarnings(current(), before).map(warning => warning.split(':')[0]), ['suppliers', 'stock']);
  write('tools/atlas-code-reviewed.json.lock', '');
  assert.throws(() => record(nodes[1]), { code: 'EEXIST' });
  assert.deepEqual(read(), before);
  fs.unlinkSync(path.join(root, 'tools/atlas-code-reviewed.json.lock'));
  record(nodes[1]);
  assert.equal(read().suppliers, before.suppliers);
  assert.deepEqual(atlasCodeWarnings(current(), read()).map(warning => warning.split(':')[0]), ['suppliers']);
  assert.match(atlasCodeWarnings(current(), { stock: read().stock })[0], /^suppliers: нет отметки/);

  record(nodes[0]);
  fs.unlinkSync(path.join(root, 'suppliers/code.js'));
  assert.deepEqual(atlasCodeWarnings(current(), read()).map(warning => warning.split(':')[0]), ['suppliers']);
});
