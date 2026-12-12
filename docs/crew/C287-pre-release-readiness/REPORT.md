# C287 — отчёт запусков

> Здесь сохраняются только фактические результаты периодических запусков. Старые PASS не переносятся на новый SHA автоматически.

## Контрольное восстановление 12.12.2026

**NO-GO сохраняется.** Координатор принял P0-07 для одного снимка в изолированной среде. Совпали счётчики и индексы 164 коллекций и 40 896 документов. CRC проверен у 4 155 файлов uploads. Временный ZIP, контейнер и том удалены. Автоматическая проверка действий отклонила очистку двух защищённых временных дампов. Владелец разрешил удалить только эту папку. Повторная попытка снова отклонена до запуска. Очистка ещё не подтверждена. В Пульте подготовлен ручной пункт с отметкой после удаления. Для P0-06 остаётся подтверждение назначения хранилища. [Протокол P0-07](evidence/restore-isolated.md) · [Метаданные P0-06](evidence/backup-metadata.md)

## Проход 12.12.2026

**Вердикт координатора · NO-GO.** Приняты все 32 результата на `7c234e8c`. Блокирует P0-02 с 1 critical и 3 high, разбор ведётся в [C288-MONGOOSE](../../../starozhil/PLAN.md#task-C288-MONGOOSE) и [C288-ДРАЙВЕРЫ](../../../starozhil/PLAN.md#task-C288-ДРАЙВЕРЫ). Открыты P0-06…09 (резервная копия, восстановление, внеплощадочное хранение и рабочие доступы), P0-10 (миграции и индексы на копии) и P1-01…09/11…13, в том числе полный E2E, браузерная приёмка и авторизованный смоук. Повтор после исправлений и получения свидетельств, ближайшая сверка 14.12.2026.

- Исходник `main` / `7c234e8cf2d3271049b31410909e647809c1e4ea`. Дельта к тегу v2.203 — 2 регрессионных теста и документы/инструкции. Отдельный WIP `a6987c96` вне кандидата.
- C312, project guard 7/7, типы, Nest build и 434/434 юнит-набора (4521/4521 тестов) прошли. ESLint — 0 ошибок, 227 предупреждений.
- C088 — PARTIAL, код 2. Этапы без внешних условий прошли, пропуски отражены в его журнале. Штатный dc check — PASS, код 0. Пройдены тесты приложения по 137 файлам.
- C309 в Chromium — 19/19, оба теста из `bd41bc71` прошли. Проверены действия, повторное открытие, соседняя строка и ячейки скачанного XLSX. Контур — учебные фикстуры. Запись в Mongo и исторические оригиналы фото требуют отдельной приёмки.
- Аудит production-зависимостей — FAIL (1 critical, 3 high, 19 moderate). Первый нерешённый шаг P0-02 — backend и архитектор сверяют четыре блокирующих advisories по путям работы приложения и совместимость решения с MongoDB 4.4. Затем повторяют аудит и передают результат координатору.
- E2E и экспорт API пропущены из-за отсутствия доступного выделенного rs0. Подтверждения владельца по P0-06…09 ожидаются.
- Следующая сверка открытых пунктов — 14.12.2026 или раньше при появлении доказательств. [32 результата](CHECKLIST.md#проход-12122026--7c234e8cf2d3271049b31410909e647809c1e4ea) · [доказательства и журналы](evidence/2026-12-12.md).

## Исторический статус от 01.12.2026

- Дата создания: 2026-12-01
- Последняя проверка: **2026-12-01 ~15:00 (МСК)** · SHA `13710920` (+ cleanup)
- Решение: **`PREVIEW-ONLY`** — P0-06…09 без владельца; cleanup PLAN/веток/worktree выполнен
- GO не объявлен. Тег/выпуск — только по `datacore-deploy` после OWNER.
- Полный исходный аудит: `docs/crew/pre-release-readiness/REPORT-FULL.md`
- Cleanup: [CLEANUP-REPORT.md](CLEANUP-REPORT.md) · moderate 15: `evidence/c287-cleanup-moderate-15.md`
- Запрос владельцу P0-06…09: `docs/QUESTIONS.md` §3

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

## Запуск 2026-12-01 ~15:00 (координатор, cleanup PLAN/ветки/worktree)

```text
Дата/время: 2026-12-01 ~14:50–15:10 МСК
SHA: 13710920c0d06e6a42a07f48539be6642d4675de (база) → cleanup-коммит
Модель/роль: координатор Cursor
Пункты: PLAN open→решения; C287 P0-06…09 запрос; P1 EXCLUDED/PARTIAL; ветки; worktree
Команды:
  node tools/logs/rewrite-plan-c287.cjs
  node docs/crew/C283-project-reliability/evidence/verify-plan.mjs → PASS
  corepack pnpm audit --prod --json → 0/0/15 moderate
  git branch -d / format-patch+branch -D; git worktree remove; prune
Результаты:
  PLAN: у владельца 83, отложено 151, [x] 34; verify-plan PASS
  C287: PREVIEW-ONLY; moderate акт в evidence/c287-cleanup-moderate-15.md
  ветки: только main; архив docs/crew/archive/branches/
  worktree: 2 (main + tools/.night/worktree)
Evidence: CLEANUP-REPORT.md, archive/branches/INDEX.md, QUESTIONS.md §3
Новые блокеры: ответ владельца P0-06…09 + moderate accept/fix
Следующий пункт: OWNER артефакты backup/restore/off-site/secrets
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

## Запуск 2026-12-01 ~11:50 (исполнитель, P0-02 follow-up + P1-01 старт)

```text
Дата/время: 2026-12-01 ~11:50 МСК
SHA: 6584cbc5 (main; merge wip/c287-moderate), origin/main обновлён
Модель/роль: исполнитель DeepSeek (K2)
Пункты: P0-02 (file-type), P1-01 (запуск)
Команды: corepack pnpm install; pnpm audit --prod --json; tsc; jest; nest build; node tools/dc.mjs night
Результаты:
  P0-02 follow-up — file-type 21.3.4 (override); moderate 17 → 15, critical/high 0;
         FileTypeValidator/ParseFilePipe в коде не используются → риск рантайма нулевой
  Проверки — tsc 0, unit 430/430 (4399), build 0
  P1-01 — запущен полный night-прогон локально (Docker); результат — отдельной записью
Evidence: evidence/c287-moderate/, MODERATE-FILE-TYPE-REPORT.md
Следующий пункт: дождаться night → P1-01; OWNER P0-06…09
```

## Ночной прогон 2026-12-01 11:51 (P1-01, SHA 6584cbc5)

```text
Дата/время: 2026-12-01 11:51–12:21 МСК
SHA: 6584cbc5 (origin/main)
Модель/роль: исполнитель DeepSeek (K2), локальный Docker
Пункты: P1-01
Команды: node tools/dc.mjs night
Результаты:
  FAIL — test/e2e/c169-photo-intake.e2e-spec.ts:124
         «принимает PDF ровно в 20 МиБ, больший файл отклоняет до резервации»
         expected 413, got 409
  Остальные группы: 5+1+1+2+1+1+1 наборов (108+6+3+14+4+7+16 тестов) — PASS
Причина: multer 2.5+ трактует limits.fileSize как максимум включительно
         (busboy получает fileSize+1); при limit = MAX+1 файл MAX+1 проходит
         и падает на проверке размера → 409 вместо 413.
Исправление: e123c946 — fileSize = MAX (20 МиБ и 15 МиБ), +1 убран.
Evidence: tools/.night/runs/2026-12-01_115129/, tools/logs/20261201-122100-night.log
Следующий пункт: повторный night на e123c946
```

## Ночной прогон 2026-12-01 12:24 (P1-01, SHA e123c946)

```text
Дата/время: 2026-12-01 12:22–12:43 МСК
SHA: e123c946 (origin/main)
Модель/роль: исполнитель DeepSeek (K2), локальный Docker
Пункты: P1-01
Команды: node tools/dc.mjs night
Результаты:
  PASS — 117 наборов, 1008 тестов: night 105/850, c172-release 5/108,
         c188-external 1/6, c198-acts 1/3, c240-c242 2/14,
         c244-photo 1/4, c274-stock 1/7, t26 1/16; exit 0
  c169-photo-intake после правки e123c946 — PASS
Замечание: выпускной отчёт full-e2e.json не сохранён — в рабочей копии были
  незакоммиченные доки (REPORT/CHECKLIST), checkInputs отказал.
Evidence: tools/.night/runs/2026-12-01_122252/, tools/logs/20261201-124326-night.log
Следующий пункт: коммит доков → повторный night для full-e2e.json
```

## Ночной прогон 2026-12-01 12:44 (P1-01, SHA 03a401c8) — выпускной отчёт

```text
Дата/время: 2026-12-01 12:44–13:04 МСК
SHA: 03a401c8a8cbbc00f61560a43a9b49d89fc11c68 (origin/main, чистое дерево)
Модель/роль: исполнитель DeepSeek (K2), локальный Docker
Пункты: P1-01
Команды: node tools/dc.mjs night
Результаты:
  PASS — 117/117 наборов, 1008 тестов, failed/skipped/missing 0; exit 0
  группы: night 105/850, c172-release 5/108, c188 1/6, c198 1/3,
  c240-c242 2/14, c244 1/4, c274 1/7, t26 1/16
  Выпускной отчёт сохранён: tools/.night/runs/2026-12-01_124427/full-e2e.json
Evidence: docs/crew/C287-pre-release-readiness/evidence/full-e2e.json (+ c287-p1-01-summary.json)
Следующий пункт: OWNER P0-06…09; P1-02 UI-ACCEPTANCE на стенде
```
