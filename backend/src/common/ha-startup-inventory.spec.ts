import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';

const src = join(__dirname, '..');
const hooks = new Set(['onModuleInit', 'onApplicationBootstrap']);
const timers = new Set(['Cron', 'CronJob', 'Interval', 'Timeout', 'setInterval', 'setTimeout', 'setImmediate', 'queueMicrotask']);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return /(?<!\.spec|\.test|\.d)\.ts$/.test(entry.name) ? [file] : [];
  });
}

function collect() {
  const discovered: string[] = [];
  const guarded: string[] = [];
  for (const file of sourceFiles(src)) {
    const raw = readFileSync(file, 'utf8');
    if (!/on(?:ModuleInit|ApplicationBootstrap)|Cron|Interval|Timeout|Immediate|queueMicrotask/.test(raw)) continue;
    const name = relative(src, file).split(sep).join('/');
    const source = ts.createSourceFile(file, raw, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isMethodDeclaration(node) && node.body && hooks.has(node.name.getText(source))) {
        const key = name + ':' + node.name.getText(source);
        discovered.push(key);
        if (node.body.getText(source).includes('.runStartup(')) guarded.push(name);
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const callee = node.expression;
        const id = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
        if (timers.has(id)) discovered.push(name + ':' + id);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { discovered: discovered.sort(), guarded: guarded.sort() };
}

const seeds = [
  'admin', 'categories', 'color-references', 'counterparty-roles', 'currencies', 'departments', 'feature-flags',
  'org-roles', 'settings', 'statuses', 'units', 'work-roles', 'write-off-reasons',
].map(name => 'common/seed/' + name + '.seed.ts:onApplicationBootstrap');

const business = [
  ...seeds,
  'modules/design/design-sticker.service.ts:onApplicationBootstrap',
  'modules/dictionary-label/dictionary-label.service.ts:onApplicationBootstrap',
  'modules/expense-articles/expense-articles.service.ts:onModuleInit',
  'modules/order-line-plan/order-line-plan.service.ts:onModuleInit',
  'modules/permissions/permissions.service.ts:onModuleInit',
  'modules/product-passport/passport-install.seed.ts:onApplicationBootstrap',
  'modules/productattachments/productattachments.service.ts:onModuleInit',
  'modules/work-type/work-type.service.ts:onModuleInit',
  'modules/zones/zones.service.ts:onApplicationBootstrap',
];

const recurring = [
  'modules/control/control.service.ts:onModuleInit',
  'modules/control/control.service.ts:setInterval',
  'modules/disk/offsite.ts:onModuleInit',
  'modules/disk/offsite.ts:setInterval',
  'modules/productattachments/productattachments.service.ts:setInterval',
  'modules/zones/zones.service.ts:setInterval',
];

const technical = [
  'common/data-version/data-version.service.ts:onApplicationBootstrap',
  'common/data-version/data-version.service.ts:setTimeout',
  'common/data-version/data-version.service.ts:setTimeout',
  'common/middleware/permissions-boot-validator.ts:onApplicationBootstrap',
  'common/seed/admin-password-drift-detector.ts:onApplicationBootstrap',
  'modules/control/questions/questions.service.ts:onModuleInit',
  'modules/control/switch/switch.service.ts:onModuleInit',
  'modules/control/switch/switch.service.ts:setInterval',
  'modules/control/switch/switch.service.ts:setInterval',
  'modules/control/switch/switch.service.ts:setTimeout',
  'modules/disk/security.ts:setInterval',
  // C337 · после первой части освобождает оперативную память процесса, без операций с диском и БД.
  'modules/offers/project-parts.ts:setTimeout',
  'modules/productattachments/attachment-upload.guard.ts:setTimeout',
  'modules/productattachments/income-attachment-upload.guard.ts:setTimeout',
  'modules/product-passport/passport-registry.service.ts:onModuleInit',
  'modules/product-requests/product-requests.service.ts:onModuleInit',
  'modules/role/role.service.ts:onModuleInit',
  'modules/salesorders/order-archive.service.ts:onApplicationBootstrap',
  'modules/stock/stock-catalog-name.service.ts:onModuleInit',
  'modules/stock/stock-core.service.ts:onModuleInit',
  'modules/stock-zones/stock-zones.service.ts:onModuleInit',
  'modules/stock-zones/stock-zones.service.ts:setInterval',
  'modules/supply/supply-basket-links.service.ts:onModuleInit',
  'modules/supply/supply-basket-template.service.ts:onModuleInit',
  'modules/supply/supply-basket.service.ts:onModuleInit',
  // Создают только индексы очереди источников, временных планов и квитанций.
  'modules/supply/supply-import-action.service.ts:onModuleInit',
  'modules/supply/supply-imports.service.ts:onModuleInit',
  'modules/work/work-media.service.ts:onApplicationBootstrap',
  'modules/work/work.service.ts:onApplicationBootstrap',
];

describe('C330 · обработчики запуска и повторяющиеся задачи', () => {
  it('требует явной классификации каждой новой точки запуска', () => {
    expect(existsSync(join(src, 'app.module.ts'))).toBe(true);
    const { discovered, guarded } = collect();
    expect(discovered).toEqual([...business, ...recurring, ...technical].sort());
    expect(guarded).toEqual(business.map(entry => entry.split(':')[0]).sort());
  });
});
