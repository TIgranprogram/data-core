# C287 — отчёт запусков

> Здесь сохраняются только фактические результаты периодических запусков. Старые PASS не переносятся на новый SHA автоматически.

## Текущий статус

- Дата создания: 2026-12-01
- Последняя проверка: **2026-12-01 ~11:35 (МСК)** · SHA `6b687225`
- Решение: **`PREVIEW-ONLY`** — P0-01…P0-05 PASS на merge SHA; P0-06…P0-10 SKIP (нет владельца); P1 не закрыты для stable
- GO не объявлен. Тег/выпуск — только по `datacore-deploy` после OWNER.
- Полный исходный аудит: `docs/crew/pre-release-readiness/REPORT-FULL.md`
- Evidence merge: `evidence/c287-p0-02-merged/` · moderate: `evidence/c287-p0-02-merged/moderate-fix-accept.md`

## Протокол записи

Для каждого запуска добавлять:

```text
Дата/время:
SHA:
Модель/роль:
Пункты:
Команды:
Результаты:
Evidence:
Новые блокеры:
Следующий пункт:
```

## Запуск 2026-12-01 ~11:30 (координатор, P0-gate)

```text
Дата/время: 2026-12-01 11:30–11:40 МСК
SHA: 6b687225bafa508456e02437a0e198234f6f3473
  (предки: 6d532da9 docs WIP, f8795afc e2e P2-07, 348bc247 deps, merge no-ff)
Модель/роль: координатор Cursor
Пункты: P0-01…P0-11, P1-01…P1-13 (статусы), P2-07
Команды:
  git status / docs-only commit / test e2e commit / push main
  git merge --no-ff wip/c287-deps (сохраняет 348bc247)
  cd backend && corepack pnpm install --frozen-lockfile  → exit 0
  corepack pnpm audit --prod --json                     → exit 1 (moderate)
  npx tsc --noEmit; npx nest build; npx jest --runInBand --silent
Результаты:
  P0-01 PASS — main чистый, origin обновлён
  P0-02 PASS — critical 0 / high 0; 17 moderate → fix/accept (file-type×2 = fix, остальное accept до OWNER)
  P0-03 PASS — typecheck exit 0
  P0-04 PASS — build exit 0
  P0-05 PASS — 430/430 · 4399/4399 · exit 0
  P0-06…P0-10 SKIP — нет действий владельца / нет QA restore
  P0-11 PREVIEW-ONLY — stable GO запрещён без OWNER P0-06…09
  P1-01 ☐ исключено до C285 lab
  P1-02 PARTIAL — план есть, снимков нет
  P1-03 ☐ · P1-05 ☐ · P1-08 ☐ · P1-09 ☐ · P1-11 ☐ · P1-12 ☐
  P1-04 PARTIAL — договор/счёт OUT (C284); заявка/заказ ждут targeted e2e
  P1-06 PARTIAL — только project-guard.yml, нет tsc/unit/e2e CI jobs
  P1-07 PARTIAL — TRUST_PROXY=1 доверяет всем; сужение — OWNER
  P1-10 PARTIAL — IN/OUT черновик, ждёт OWNER
  P1-13 PARTIAL — владельцы/сроки проставлены в CHECKLIST
Evidence: evidence/c287-p0-02-merged/ (+ moderate-fix-accept.md)
Новые блокеры:
  1) OWNER: backup/restore/off-site/secrets (P0-06…09)
  2) OWNER: принять moderate accept/fix (особенно file-type)
  3) P1 lab/UI/CI/smoke до stable
Следующий пункт: OWNER подтверждает P0-06…09 и moderate; затем C285 E2E + UI-ACCEPTANCE
```

## Запуск 2026-12-01 (координатор, локальный K0 + audit)

```text
Дата/время: 2026-12-01 10:35–10:45 МСК
SHA: e21c0a436299f98496ada597eb5bb7bbbdc9763d (main = origin/main)
Модель/роль: координатор Cursor (K0 механика + первичный K2-сбор audit)
Пункты: P0-01…P0-05, P0-06…P0-10 (статус), P0-11, P2-01
Команды:
  git rev-parse HEAD; git status --short --branch
  cd backend && npx tsc --noEmit
  cd backend && npx nest build
  cd backend && npx jest --runInBand --silent
  cd backend && npx eslint "src/**/*.ts" --max-warnings=99999
  cd backend && npx pnpm audit --prod --json
Результаты:
  P0-01 PARTIAL — ветка main синхронна с origin; WIP: M BOARD/PLAN/C044/C280 + ?? C284/C287/pre-release-readiness
  P0-02 FAIL — metadata: critical 3, high 34, moderate 26, low 5 (exit 1); без решения владельца
  P0-03 PASS — typecheck exit 0
  P0-04 PASS — nest build exit 0
  P0-05 PASS — 430 suites / 4399 tests, exit 0, ~65 s
  P0-06 SKIP — нужен OWNER + разрешённый deploy-процесс
  P0-07 SKIP — restore-drill только с явным «да» на изолированной копии
  P0-08 SKIP — off-site / custody пароля (см. C068-13)
  P0-09 SKIP — production secrets без чтения агентом; акт владельца
  P0-10 SKIP — миграции/индексы на QA-копии в этом прогоне не гонялись
  P0-11 NO-GO — есть открытые P0
  P2-01 PASS — 227 warnings / 0 errors на src/**/*.ts (совпало с baseline аудита)
Evidence: evidence/20261201-103546/ (typecheck, build, unit, lint, audit-prod.json, audit-summary.json)
Новые блокеры:
  1) Нечистое дерево — нельзя смешивать release с WIP C287/C284/PLAN
  2) pnpm audit --prod: 3 critical (cross-spawn, mongoose sanitizeFilter/countDocuments, proxy-addr) + 34 high
  3) Backup / restore / off-site / secrets — без владельца
Следующий пункт:
  A) зафиксировать/отложить WIP → чистый SHA и повторить P0-01
  B) разбор P0-02 (K2/K3): какие advisories чинить / принять риском
  C) OWNER: P0-06…P0-09 или явный PREVIEW-ONLY scope
```

### Critical из audit (имена пакетов, без секретов)

| Пакет | Title |
|---|---|
| cross-spawn | Command injection on Windows when spawning batch files |
| mongoose | sanitizeFilter not applied on countDocuments |
| proxy-addr | IP spoofing via IPv4-mapped IPv6 trust subnet |

Полный список critical/high модулей: `evidence/20261201-103546/audit-summary.json`  
(модули: body-parser, brace-expansion, compression, cross-spawn, glob, joi, js-yaml, lodash, mongoose, multer, proxy-addr, sharp).

## Независимые исходные результаты 2026-12-01 (до этого прогона)

- Typecheck: PASS.
- Unit: PASS — 430 suites, 4399 tests.
- Security-аудитор сообщил `pnpm audit --prod --json`: 3 critical, 34 high, 26 moderate, 5 low; требуется повторная проверка на текущем lockfile.
- Operational-аудит: build PASS, lint PASS с 227 warnings, compose config PASS; E2E, production smoke и фактический restore-drill в этой сессии не запускались.
- Product-аудит: NO-GO; нужен scope freeze и browser/runtime acceptance.

Повтор на `e21c0a43` подтвердил те же цифры unit/lint/audit; evidence привязано к папке запуска.

## Запуск 2026-12-01 (исполнитель, K2-триаж, read-only)

```text
Дата/время: 2026-12-01 ~11:00 МСК
SHA: e21c0a436299f98496ada597eb5bb7bbbdc9763d
Модель/роль: исполнитель DeepSeek (K2), read-only
Пункты: P0-01 (инвентаризация), P0-02 (разбор audit), P1-10 (черновик), P1-02 (план)
Команды: git rev-parse HEAD; git status --short --branch; чтение audit-summary.json;
           Select-String pnpm-lock.yaml (mongoose/proxy-addr/cross-spawn); grep main.ts trust proxy
Результаты:
  P0-01 PARTIAL — WIP только docs (BOARD/PLAN/C044/C280/C284/C287); backend/pwa не затронуты,
         артефакт сборки не загрязнён
  P0-02 FAIL — триаж готов: чинить mongoose 8.24.7, proxy-addr 2.0.8, body-parser 1.20.9+,
         multer 2.5.0, sharp 0.35.5, joi 17.13.9, js-yaml 4.3.2, compression 1.8.2;
         принять: glob CLI, brace-expansion; cross-spawn — override (вне HTTP-пути);
         lodash _.template не используется
  P1-10 PARTIAL — черновик IN/OUT, нужно подтверждение владельца
  P1-02 PARTIAL — план браузерной приёмки, прогон не делался
Evidence: docs/crew/C287-pre-release-readiness/TRIAGE-2026-12-01.md
Новые блокеры: нет новых; P0-02 требует отдельного ТЗ на обновление зависимостей
Следующий пункт:
  A) координатору — док-коммит WIP → P0-01 PASS
  B) отдельное ТЗ на апгрейд зависимостей (P0-02)
  C) владельцу — scope IN/OUT (P1-10)
```
