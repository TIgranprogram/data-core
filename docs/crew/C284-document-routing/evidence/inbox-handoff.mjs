import assert from 'node:assert/strict';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { openRoot, arrivalsOf, describeSource, readOriginal, sha256 } from '../../../../tools/document-intake/store.mjs';
import { analyze, reviewStatus } from '../../../../tools/document-intake/analysis.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'c284-inbox-handoff-'));
const owner = 'учебный-оператор';
const target = 'http://127.0.0.1:3102/api';
const options = { root, apiBase: target, model: 'учебная', scope: 'incoming' };
const deps = { stableMs: 100, connect: () => ({ get: async url => {
  assert.equal(url, '/auth/me'); return { id: owner, role: 'manager', canMoney: true };
} }) };
try {
  const store = await openRoot(root, { localized: true });
  const original = Buffer.from('Учебный исходник без распознанного формата.');
  const next = Buffer.from('Вторая редакция учебного исходника.');
  const put = (name, bytes) => writeFile(path.join(store.folders.inbox, name), bytes, { flag: 'wx' });
  const writer = await open(path.join(store.folders.inbox, 'Первый.dat'), 'wx');
  try {
    await writer.write(original.subarray(0, 8));
    await wait(120);
    const incomplete = await analyze(options, deps);
    assert.equal(incomplete.processed, 0);
    assert.equal((await arrivalsOf(store)).length, 0);
    await writer.write(original.subarray(8));
  } finally { await writer.close(); }
  await wait(120);
  assert.equal((await analyze(options, deps)).processed, 1);
  await put('Копия.dat', original);
  await put('Первый.dat', next);
  await wait(120);
  assert.equal((await analyze(options, deps)).processed, 2);
  const reopened = await openRoot(root, { create: false });
  const saved = await arrivalsOf(reopened);
  assert.equal(new Set(saved.map(r => r.arrivalId)).size, 3);
  assert.equal(new Set(saved.map(r => r.batchId)).size, 2);
  for (const row of saved) {
    const bytes = await readOriginal(reopened, row, undefined, row.state);
    assert.equal(sha256(bytes), row.hash);
    assert.equal(bytes.equals(original) || bytes.equals(next), true);
    assert.deepEqual(row.source, { version: 1, byteLength: bytes.length, container: 'unknown' });
    assert.equal(row.reviewOwner, owner); assert.equal(row.reviewTarget, target);
  }
  const report = await reviewStatus({ root, owner, target, collapseCopies: true });
  assert.equal(report.counts.question, 2);
  const copy = report.items.find(item => item.hash === sha256(original));
  assert.deepEqual(copy.copies.map(c => c.name).sort(), ['Копия.dat','Первый.dat'].sort());
  assert.equal(report.items.find(item => item.hash === sha256(next)).copies, undefined);
  for (const [hex, format] of [['255044462d','pdf'],['504b0304','zip'],['89504e470d0a1a0a','png'],['ffd8ffe0','jpeg']]) {
    assert.equal(describeSource(Buffer.from(hex, 'hex')).container,format);
  }
  console.log('PASS: запись в открытую папку, незаконченный файл, 2 партии, 3 поступления, 2 редакции, 3 оригинала, размер и сигнатура, повторное открытие и история одинаковых копий.');
} finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
