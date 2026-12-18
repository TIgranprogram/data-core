import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from '../backend/node_modules/typescript/lib/typescript.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = (bin, ...args) => execFileSync(bin, args, { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
// Привязка по символам учитывает затенение локальными параметрами, а не только имя вызова.
function factoryResolver(doc) {
  const sources = new Set(['table', 'treeTable', 'rowsTable']);
  const imports = new Map();
  const namespace = Symbol('kit');
  for (const stmt of doc.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const named = stmt.importClause?.namedBindings;
    if (!named) continue;
    const spec = stmt.moduleSpecifier.text;
    if (!/(?:^|\/)(?:kit(?:\/index)?|table|tree-table|rows-table)(?:\.m?js)?$/.test(spec) &&
        !(doc.fileName.includes('/ui/kit/') && spec === './index.js')) continue;
    if (ts.isNamespaceImport(named)) imports.set(named, namespace);
    else for (const item of named.elements) {
      const fn = item.propertyName?.text ?? item.name.text;
      if (sources.has(fn)) imports.set(item, fn);
    }
  }
  if (!imports.size) return () => undefined;
  const options = { allowJs: true, noResolve: true, noLib: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = () => doc;
  const checker = ts.createProgram([doc.fileName], options, host).getTypeChecker();
  function resolve(expr, seen = new Set()) {
    if (!expr || seen.has(expr)) return;
    seen.add(expr);
    if (ts.isParenthesizedExpression(expr)) return resolve(expr.expression, seen);
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
      const key = ts.isPropertyAccessExpression(expr) ? expr.name.text :
        ts.isStringLiteralLike(expr.argumentExpression) ? expr.argumentExpression.text : null;
      if (sources.has(key) && resolve(expr.expression, seen) === namespace) return key;
      return;
    }
    if (!ts.isIdentifier(expr)) return;
    const decl = checker.getSymbolAtLocation(expr)?.declarations?.[0];
    if (!decl) return;
    if (imports.has(decl)) return imports.get(decl);
    if (ts.isVariableDeclaration(decl) && (decl.parent.flags & ts.NodeFlags.Const)) return resolve(decl.initializer, seen);
    if (ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent)) {
      const variable = decl.parent.parent;
      const key = (decl.propertyName ?? decl.name).text;
      if (ts.isVariableDeclaration(variable) && (variable.parent.flags & ts.NodeFlags.Const) &&
          sources.has(key) && resolve(variable.initializer, seen) === namespace) return key;
    }
  }
  return resolve;
}

export function scanTables(file, text) {
  const rows = [];
  const area = file.startsWith('backend/admin/') ? 'admin' : 'pwa';
  const record = (kind, pos, note = '') => rows.push({ area, file, line: text.slice(0, pos).split('\n').length, kind, note });
  if (file.endsWith('.html')) {
    for (const match of text.matchAll(/<!--[^]*?-->|<table\b[^>]*>/gi)) {
      if (!match[0].startsWith('<!--')) record('html', match.index, match[0].match(/\bid=["']([^"']+)/)?.[1]);
    }
    return rows;
  }
  const doc = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (doc.parseDiagnostics.length) throw Error('Ошибка разбора ' + file);
  const resolve = factoryResolver(doc);
  const prop = (obj, key) => obj && ts.isObjectLiteralExpression(obj) && obj.properties.find(p => p.name?.text === key);
  function walk(node) {
    if (ts.isPropertyAssignment(node) && node.name.text === 'list' && ts.isObjectLiteralExpression(node.initializer) && (prop(node.initializer, 'columns') || node.initializer.properties.some(p => ts.isSpreadAssignment(p) && p.expression.name?.text === 'list'))) {
      record('list-config', node.getStart(doc));
    }
    if (ts.isCallExpression(node)) {
      const arg = node.arguments[0];
      const expr = node.expression;
      const name = ts.isIdentifier(expr) ? expr.text : expr.name?.text;
      const fn = resolve(expr);
      if (['table','rowsTable','treeTable'].includes(fn)) {
        const mode = prop(arg, 'mode')?.initializer?.text;
        const label = prop(arg, 'label');
        record(mode === 'input' ? 'input' : fn, node.getStart(doc), label?.initializer?.text ?? (label ? 'динамическая подпись' : ''));
      } else if (['h','el','createElement'].includes(name) && arg?.text === 'table') record('dom', node.getStart(doc));
    }
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /<table\b/i.test(node.text)) {
      for (const hit of node.getText(doc).matchAll(/<table\b/gi)) record('template', node.getStart(doc) + hit.index);
    }
    ts.forEachChild(node, walk);
  }
  walk(doc);
  return rows;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = run('git', 'ls-files', '-z', 'backend/pwa', 'backend/admin').split('\0')
    .filter(f => /\.(?:m?js|html)$/.test(f) && !/(?:\.test\.|\.min\.|\/vendor\/)/.test(f));
  const rows = files.flatMap(file => scanTables(file, readFileSync(new URL('../' + file, import.meta.url), 'utf8')));
  const paths = [...new Set(rows.map(r => r.file))];
  const plan = JSON.parse(run(process.execPath, 'backend/scripts/review-scope.mjs', 'owners', '--plan', '--json', ...paths));
  const owners = new Map(plan.map(p => [p.path, p]));
  for (const row of rows) {
    const { owner, reviewers } = owners.get(row.file);
    Object.assign(row, { owner, reviewers });
  }
  const summarize = items => ({ files: new Set(items.map(r => r.file)).size, sites: items.length,
    kinds: Object.fromEntries(Object.entries(Object.groupBy(items, r => r.kind)).map(([k, v]) => [k, v.length])) });
  const summary = { revision: run('git','rev-parse','HEAD').trim(), examined: files.length, all: summarize(rows),
    pwa: summarize(rows.filter(r => r.area === 'pwa')), admin: summarize(rows.filter(r => r.area === 'admin')),
    exceptions: paths.filter(f => owners.get(f).owner !== 'frontend' || !owners.get(f).reviewers.includes('designer') || !owners.get(f).reviewers.includes('tables')) };
  if (process.argv.includes('--check') && summary.exceptions.length) throw Error('Нет проверки таблиц: ' + summary.exceptions.join(', '));
  if (!rows.length) throw Error('Таблицы не найдены, проверьте область поиска');
  if (process.argv.includes('--json')) console.log(JSON.stringify({ summary, rows }, null, 2));
  else {
    console.log(JSON.stringify(summary, null, 2));
    if (!process.argv.includes('--summary')) for (const row of rows) console.log([row.file + ':' + row.line, row.kind, row.owner, row.reviewers.join(','), row.note].join('\t'));
  }
}
