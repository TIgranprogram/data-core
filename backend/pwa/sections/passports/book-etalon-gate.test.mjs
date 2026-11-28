/** C141: единая книжка из всех принятых входов и канонический iLogic. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEtalon, ETALON_GATES } from '../../../../tools/etalon-gate.mjs';

const pwaRoot = fileURLToPath(new URL('../..', import.meta.url));
const root = fileURLToPath(new URL('../../../../', import.meta.url));

test('C141: входы используют книжку паспорта', () => {
  const findings = checkEtalon(root, ETALON_GATES.docs);
  assert.deepEqual(findings, [], findings.join('\n'));
});

test('C141: канон iLogic на сайте (статика)', () => {
  const path = join(pwaRoot, 'ilogic', 'passport-images.iLogicVb');
  const text = readFileSync(path, 'utf8');
  assert.match(text, /UploadPassportImages/);
  assert.match(text, /kppdf-crm\.ru\/db\/api\//);
  const ui = readFileSync(join(pwaRoot, 'sections/passports/book-ilogic.js'), 'utf8');
  assert.match(ui, /ilogic\/passport-images\.iLogicVb/);
});
