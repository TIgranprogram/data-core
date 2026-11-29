import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const withoutImports = (s) => s.replace(/^import .+;\s*$/gm, '').replace(/export /g, '');
const tick = () => new Promise((resolve) => setImmediate(resolve));

function el() {
  const events = {};
  return { children: [], classList: { toggle() {} }, addEventListener(k, fn) { events[k] = fn; }, events,
    replaceChildren(...xs) { this.children = xs; }, append(...xs) { this.children.push(...xs); } };
}

test('быстрый второй выбор сохраняется после первого запроса и не сбрасывается перерисовкой', async () => {
  const timers = [], funnels = [], writes = [];
  let releaseFirst;
  const first = new Promise((resolve) => { releaseFirst = resolve; });
  let saved = {};
  const ctx = { S: { r: { passportCategory: 'BLG', textChoices: {} } }, can: true, pid: () => 'p1',
    lock: (fn) => fn(), onChanged() {},
    refreshRow: async () => { ctx.S.r = { passportCategory: 'BLG', textChoices: saved }; },
    patchPassport: async (body) => { writes.push(body); if (writes.length === 1) await first; saved = body.textChoices; } };
  const sandbox = vm.createContext({
    api: async () => ({ passportCategory: 'BLG', textChoices: saved }),
    h: () => el(), toastError: (e) => { throw e; }, V2_CATS: [],
    makeFunnel: ({ value }) => { const f = { el: el(), value, installTypeId: () => '' }; funnels.push(f); return f; },
    setTimeout: (fn) => { timers.push(fn); return fn; },
    clearTimeout: (fn) => { const i = timers.indexOf(fn); if (i >= 0) timers.splice(i, 1); },
  });
  const code = withoutImports(read('./book-choices.js')).replace("await import('../../ui/funnel.js')", '{ funnelBox: makeFunnel }');
  vm.runInContext(code + '\nglobalThis.mount = mountBookChoices;', sandbox);
  const widget = sandbox.mount(el(), ctx);
  await tick();
  const f = funnels[0];
  f.value = '{"purpose":"A"}'; f.el.events.change();
  const saving = timers.shift()();
  await tick();
  f.value = '{"purpose":"B"}'; f.el.events.change();
  await timers.shift()();
  await widget.refresh();
  assert.equal(funnels.length, 1);
  releaseFirst(); await saving;
  assert.equal(writes.length, 2);
  assert.equal(writes[1].textChoices.purpose, 'B');
  assert.equal(ctx.S.r.textChoices.purpose, 'B');
});