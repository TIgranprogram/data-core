import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkEtalon, ETALON_GATES } from './etalon-gate.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

function sample(t) {
  const temp = fs.realpathSync(os.tmpdir());
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(temp, 'dc-etalon-')));
  assert.equal(path.dirname(directory), temp);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const write = (file, text) => {
    const dest = path.join(directory, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  };
  return { directory, write };
}

test('ворота отмечают отсутствующие входы, старые вызовы и потерю эталона', t => {
  const { directory, write } = sample(t);
  const rule = { etalon: 'Учебный экран', entries: ['entry-a.js', 'entry-b.js', 'missing.js'],
    forbid: [
      { re: /legacy\(/g, why: 'старый вызов' },
      { file: 'entry-a.js', re: /retired\(/, why: 'закрытый вход' },
    ],
    require: [{ file: 'entry-b.js', re: /canonical\(/, why: 'потерян эталон' }],
  };
  write('entry-a.js', 'legacy(); retired();');
  write('entry-b.js', 'legacy(); retired();');
  assert.deepEqual(checkEtalon(directory, rule), [
    'Учебный экран · missing.js — нет файла входа',
    'Учебный экран · entry-b.js — потерян эталон',
    'Учебный экран · entry-a.js — старый вызов',
    'Учебный экран · entry-b.js — старый вызов',
    'Учебный экран · entry-a.js — закрытый вход',
  ]);
});

for (const id of ['salesorders', 'stock']) {
  test('действующий эталон участка ' + id, () => {
    const findings = checkEtalon(root, ETALON_GATES[id]);
    assert.deepEqual(findings, [], findings.join('\n'));
  });
}

test('прежние входы паспортов, заказа и склада останавливают ворота', t => {
  const { directory, write } = sample(t);
  const gates = Object.values(ETALON_GATES);
  const entries = new Set(gates.flatMap(gate => gate.entries));
  for (const file of entries) write(file, fs.readFileSync(path.join(root, file), 'utf8'));
  const change = (file, from, to) => {
    const source = fs.readFileSync(path.join(directory, file), 'utf8');
    const changed = source.replace(from, to);
    assert.notEqual(changed, source);
    write(file, changed);
  };
  change('backend/pwa/sections/docs.js', /\s*$/, '\npassportFill();\n');
  change('backend/pwa/sections/salesorders.js', 'const orderCard = screenCard({',
    'const orderCard = screenCard({\n  tabs: () => [],');
  change('backend/pwa/main.js', 'FN.mountPipeGrid({ readOnly: stockAccess.readOnly })', 'FN.mountPipeGrid()');
  const outcome = (id, reason) => assert.match(checkEtalon(directory, ETALON_GATES[id]).join('\n'), reason);
  outcome('docs', /возвращена старая анкета passportFill/);
  outcome('salesorders', /вернулись старые вкладки/);
  outcome('stock', /складская сетка открывается без режима чтения/);
});
