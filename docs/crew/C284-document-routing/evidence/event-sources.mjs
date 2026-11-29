import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { withTestApp } from '../../../../tools/isolated-test-app.mjs';
import { analyze, reviewStatus } from '../../../../tools/document-intake/analysis.mjs';
import { openRoot, IntakeError, arrivalsOf } from '../../../../tools/document-intake/store.mjs';
import { sendDiagnostics } from '../../../../tools/document-intake/diagnostics.mjs';

await withTestApp(async (origin, db, credentials) => {
  const apiBase = origin + '/api';
  const login = await fetch(apiBase + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: credentials.TEST_ADMIN_USERNAME, password: credentials.TEST_ADMIN_PASSWORD }) });
  assert.equal(login.status, 200);
  const { access } = await login.json();
  const headers = { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' };
  const me = await fetch(apiBase + '/auth/me', { headers });
  assert.equal(me.status, 200);
  const owner = (await me.json()).id;
  const siteEvent = { eventId: randomUUID(), kind: 'action', section: 'products', message: 'Учебная ошибка приложения' };
  const site = await fetch(apiBase + '/client-errors/events', { method: 'POST', headers, body: JSON.stringify(siteEvent) });
  assert.equal(site.status, 200);
  assert.deepEqual(await site.json(), { eventId: siteEvent.eventId });

  for (const [code, stage] of [['MODEL_UNAVAILABLE', 'proposing'], ['EXTRACTOR', 'extracting']]) {
    const root = await mkdtemp(path.join(tmpdir(), 'datacore-c284-source-'));
    try {
      const store = await openRoot(root, { localized: true });
      await writeFile(path.join(store.folders.inbox, 'private-marker.pdf'), '%PDF-1.4\nPrivate-input-data\n%%EOF\n');
      const failure = () => { throw new IntakeError(code, 'private diagnostic text'); };
      const paused = await analyze({ root, token: access, model: 'synthetic', apiBase }, {
        stableMs: 0, extract: code === 'EXTRACTOR' ? failure : async () => ['Учебный документ для проверки квитанции.'], propose: failure,
      });
      assert.equal(paused.stopped?.code, code);
      const [entry] = await arrivalsOf(store);
      const [event] = entry.diagnostics;
      assert.equal(event.stage, stage);
      assert.equal(event.state, 'pending');
      for (const expected of [1, 0]) {
        const result = await sendDiagnostics({ root, apiBase, owner, token: async () => access });
        assert.equal(result.sent, expected);
      }
      const status = await reviewStatus({ root, owner, target: apiBase });
      assert.deepEqual(status.diagnostics, { pending: 0, confirmed: 1 });
      const rows = await db.collection('clienterrors').find({ eventId: event.eventId }).toArray();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].name, code);
      assert.equal(rows[0].action, stage);
      assert.doesNotMatch(JSON.stringify(rows), /private|\.pdf/i);
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  const overview = await fetch(apiBase + '/client-errors/top?hours=1', { headers });
  assert.equal(overview.status, 200);
  const { items } = await overview.json();
  for (const expected of ['Учебная ошибка приложения', 'MODEL_UNAVAILABLE', 'EXTRACTOR']) {
    assert.ok(items.some(row => (row.message === expected || row.name === expected) && row.count === 1));
  }
  const cases = await fetch(apiBase + '/client-errors/exceptions?status=open', { headers });
  assert.equal(cases.status, 200);
  const journal = await cases.json();
  assert.deepEqual(journal.items.map(row => [row.source, row.code]).sort(), [['model', 'MODEL_UNAVAILABLE'], ['pult', 'EXTRACTOR']]);
  assert.doesNotMatch(JSON.stringify(journal), /private|\.pdf/i);
  console.log('PASS: три синтетических события видны через штатный API обзора; повторы и закрытие/открытие журнала дают по одной записи.');
});
