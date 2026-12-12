# C287 — чеклист регулярной проверки pre-release

> Версия: 1.1 · обновлён 2026-12-01 · режим по умолчанию: read-only · запускать повторно на каждом release candidate или не реже одного раза перед выпуском.
>
> Статусы: `PASS` — доказано текущей проверкой; `FAIL` — воспроизводимая проблема; `PARTIAL` — проверена только часть; `SKIP` — нет безопасного доступа/условий. Старый результат не переносится на новый SHA.
>
> SHA предыдущего прохода: **`13710920`** (+ cleanup-коммит после). Решение координатора: **`PREVIEW-ONLY`** (P0-06…P0-09 без владельца).
>
> Модель: **K0** механика/сбор; **K1** сверка и классификация; **K2** инженерный анализ; **K3** архитектура/security; **OWNER** только владелец/доступ.

## Проход 12.12.2026 · `7c234e8cf2d3271049b31410909e647809c1e4ea`

Ниже текущие 32 результата. Таблицы ниже этого раздела сохраняют результаты предыдущих запусков. Следующая сверка открытых пунктов запланирована на 14.12.2026 либо раньше при появлении доказательств. Владелец и способ следующей проверки указаны в каждой открытой строке.

| ID | Статус | Доказательство или следующий шаг |
|---|---|---|
| P0-01 | PASS | main = origin/main по локальному ref. Дельта 14 файлов, только тесты и документы/инструкции. Отдельный WIP и правки координатора описаны в evidence. |
| P0-02 | FAIL | pnpm 9.15.0 audit --prod: 1 critical, 3 high, 19 moderate. Backend/архитектор проверяют применимость и устраняют или передают на формальное решение владельцу. |
| P0-03 | PASS | tsc --noEmit, код 0 в C088. |
| P0-04 | PASS | npm run build, код 0, локальный Nest build. |
| P0-05 | PASS | C088: 434/434 набора, 4521/4521 тестов, код 0. |
| P0-06 | SKIP | Владелец предоставляет датированный акт свежего бэкапа с проверкой целостности и назначения. Рабочий контур за пределами прохода. |
| P0-07 | SKIP | Владелец/деплой согласуют отдельный restore-drill и сверку counts, индексов, выборки и uploads. Восстановление вне текущего ТЗ. |
| P0-08 | SKIP | Владелец подтверждает независимый архив, шифрование, retention, хранителя ключа и контролируемое чтение (C068-13). |
| P0-09 | SKIP | Владелец подтверждает проверку настроек и ротации обезличенным актом, без передачи секретов. |
| P0-10 | PARTIAL | Дельта без изменений backend/src, deploy и lockfile. QA/архитектор сверяют миграции и индексы на изолированной копии. |
| P0-11 | PARTIAL | P0-02 FAIL и четыре пункта владельца открыты. Координатор сверяет доказательства и определяет допуск. |
| P1-01 | SKIP | Docker Linux engine недоступен, локальный mongod 4.4 в PATH и проверенных каталогах не найден. QA нужен отдельный rs0 и полный E2E по SHA. |
| P1-02 | PARTIAL | C309 Chromium 19/19, оба целевых теста PASS. QA/дизайнер повторяют на изолированной копии с историческими вариантами и фото, проверяют оставшуюся матрицу потоков. |
| P1-03 | PARTIAL | Фикстуры C309 покрыли 404 фото и повтор приёмки. QA проходит полную матрицу ошибок и проверяет сохранность формы/безопасность повтора. |
| P1-04 | SKIP | Проверка PATCH в фикстуре C309 не доказывает конфликт двух писателей. Backend проверяет пары конкурентных сессий на изолированном API. C284 вне scope. |
| P1-05 | SKIP | QA/агент доступа выполняют авторизованный смоук на отдельно разрешённом стенде с версией и префиксом /db/. |
| P1-06 | PARTIAL | В репозитории workflow project-guard, самостоятельных jobs typecheck/build/unit/E2E/Docker нет. Tooling сверяет required checks и покрытие. |
| P1-07 | PARTIAL | main.ts:198 включает trust proxy при TRUST_PROXY=1. README деплоя описывает перезапись X-Forwarded-For. Владелец инфраструктуры подтверждает реальную конфигурацию proxy/firewall и привязку порта. |
| P1-08 | SKIP | Владелец эксплуатации предоставляет SLO/метрики, возраст бэкапа, диск, RPO/RTO и результат доставки контрольного уведомления. |
| P1-09 | SKIP | QA измеряет p50/p95 склада и /me/counters на репрезентативной копии после согласования порогов. |
| P1-10 | PASS | ТЗ § «Проход 12.12.2026» ограничивает scope дельтой тега. C284, мобильный вид, паспорта, PDM, финансы и обработка документов вне scope. |
| P1-11 | PARTIAL | Публичная схема и backend/src без дельты. Backend экспортирует OpenAPI из сборки с изолированной Mongo и сравнивает с docs/openapi.json. |
| P1-12 | SKIP | Деплой репетирует возврат образа и отдельно подтверждает совместимость данных в разрешённой лаборатории. |
| P1-13 | PARTIAL | Ответственные и действия указаны здесь. Координатор принимает решения по открытым P1. |
| P2-01 | PASS | ESLint 0 ошибок, 227 предупреждений по 1365 файлам. Итого совпадает с историческим числом. |
| P2-02 | PARTIAL | README описывает настроенный :3001, compose по умолчанию :3000, .env.example поясняет HOST_PORT, но пример CORS только для :3000. Tooling сверяет оба профиля запуска. |
| P2-03 | PARTIAL | По дельте OpenAPI и серверная реализация без изменений. Backend проверяет расхождение экспортом из сборки вместе с P1-11. |
| P2-04 | SKIP | Мобильный вид вне scope. Дизайнер выполняет матрицу 390px/desktop при отдельном поручении владельца. |
| P2-05 | PARTIAL | Собран dist, записан SHA-256 входного файла сервера, отслеживаемых файлов в backend/dist нет. Tooling сверяет повторную чистую сборку. PDM вне scope. |
| P2-06 | PARTIAL | AuditInterceptor убирает passwordHash, password и refreshToken верхнего уровня. Архитектор проверяет другие поля, вложенные данные и каналы журнала на фикстурах. Владелец подтверждает доступ и retention. |
| P2-07 | PARTIAL | Chromium-фикстура проверила одинаковый ключ retry при приёмке. QA гоняет c287-idempotency.e2e-spec.ts на выделенной Mongo для серверного покрытия. |
| P2-08 | PARTIAL | SHA, scope, фикстуры, дельта схемы и ограничения описаны в evidence. Деплой добавляет digest образа и сверку маршрутов при отдельном выпуске. |

[Доказательства прохода](evidence/2026-12-12.md).
## P0 — обязательные блокеры stable release

| ID | Проверка и критерий | Модель | Команда/источник | Evidence | Статус |
|---|---|---|---|---|---|
| P0-01 | Зафиксировать SHA, ветку и чистоту рабочих путей. Release не смешивается с чужим WIP. | K0 | `git rev-parse HEAD; git status --short --branch` | `6b687225` · main чистый после docs+e2e+merge | **PASS** |
| P0-02 | Dependency audit текущего lockfile: critical/high исправлены, обоснованы или приняты владельцем. | K2 → K3 | `cd backend && corepack pnpm audit --prod --json` | `evidence/c287-cleanup-audit.json` · 0 crit / 0 high / **15** mod · [c287-cleanup-moderate-15.md](evidence/c287-cleanup-moderate-15.md) | **PASS** |
| P0-03 | TypeScript проходит. | K0 | `npx tsc --noEmit` | `evidence/c287-p0-02-merged/typecheck.exit` = 0 | **PASS** |
| P0-04 | Production build проходит из текущего SHA. | K0 | `npx nest build` | `evidence/c287-p0-02-merged/build.exit` = 0 | **PASS** |
| P0-05 | Unit suite проходит полностью, числа зафиксированы. | K0 | `npx jest --runInBand --silent` | 430 / 4399 · `evidence/c287-p0-02-merged/unit.exit` = 0 | **PASS** |
| P0-06 | Backup создан, целостен и находится в ожидаемом хранилище; секреты не выводятся. | OWNER + K3 | только разрешённым deploy-процессом | нет действий владельца | **SKIP** |
| P0-07 | Restore-drill на изолированной БД: counts, индексы, выборка ключевых сущностей и uploads сверены. Рабочая БД не меняется. | OWNER + K3 | `deploy/synology/restore-drill.sh` на копии | нет действий владельца | **SKIP** |
| P0-08 | Off-site backup: независимое хранилище, шифрование, retention, recovery key custody и тест чтения подтверждены. | OWNER + K3 | read-only проверка инфраструктуры | C068-13 открыт; нет владельца | **SKIP** |
| P0-09 | Production access: уникальный admin password, JWT/Mongo/keyfile secrets, отсутствие placeholder/duplicate, ротация подтверждена. | OWNER + K3 | без чтения секретов агентом | нет действий владельца | **SKIP** |
| P0-10 | Миграции и индексы для этого SHA определены, идемпотентны, применены на QA-копии и проверены до release. | K2 → K3 | migration manifest + QA | не гонялось; нет QA-копии в сессии | **SKIP** |
| P0-11 | No-Go при любом неподтверждённом P0; GO только координатор после evidence review. | K3 + OWNER | сверка REPORT | **PREVIEW-ONLY** 2026-12-01 (OWNER P0-06…09 SKIP) | **PREVIEW-ONLY** |

## P1 — обязательные для стабильного релиза или явного исключения из scope

| ID | Проверка и критерий | Модель | Команда/источник | Evidence | Статус |
|---|---|---|---|---|---|
| P1-01 | Полный E2E на disposable Mongo rs0, без production DB; результат привязан к SHA. | K2 | C285 lab / `pnpm test:e2e` | **PASS** — night `03a401c8`: 117/117 наборов, 1008 тестов, 0 ошибок; `evidence/full-e2e.json` | **PASS** · владелец: координатор |
| P1-02 | Browser acceptance критичных ролей и потоков: login, admin, manager, requests, stock, orders, finance, uploads, PDF. | K1/K2 + OWNER | `docs/UI-ACCEPTANCE.md` | план в `TRIAGE-2026-12-01.md` · снимков нет | **PARTIAL** · владелец: designer+OWNER · срок: до stable |
| P1-03 | Матрица ошибок 400/401/403/404/409/413/429/500/timeout/offline; введённые данные не теряются, retry безопасен. | K2 | UI/API fixtures | не прогонялось | **EXCLUDED** из preview · владелец: qa · срок: до stable |
| P1-04 | CAS/version для критичных сущностей: заявка, заказ, договор, счёт, финансовая операция; два редактора дают 409, не overwrite. | K3 | targeted e2e | общие коллекции OUT (C284) → отдельное ТЗ | **PARTIAL** · scope: заявка/заказ IN; договор/счёт OUT · владелец: backend · срок: отдельное ТЗ |
| P1-05 | Release smoke авторизованный, не только health: representative read/write flow, version.json, API prefix `/db/`. | K2 | QA stand/release smoke | прод/стенд не трогались | **EXCLUDED** до OWNER stand · владелец: access · срок: до stable |
| P1-06 | CI required checks: typecheck, build, unit; отдельные QA jobs для E2E/Docker. | K2 | `.github/workflows/` | есть только `project-guard.yml` (нет tsc/unit/e2e jobs) | **PARTIAL** · владелец: tooling · срок: до stable |
| P1-07 | Backend-порт и `TRUST_PROXY` безопасны: loopback/reverse proxy/firewall подтверждены, forwarded headers очищаются. | K3 + OWNER | `main.ts:198` + host evidence | код: `TRUST_PROXY===1` → trust all; сужение хопов — OWNER | **PARTIAL** · владелец: OWNER infra · срок: до stable |
| P1-08 | Observability: error tracking, latency/error metrics, backup-age/disk alerts, on-call, RPO/RTO и тестовое alert delivery. | K2/K3 + OWNER | health/deploy docs | акт владельца не получен | **EXCLUDED** из preview · владелец: OWNER · срок: до stable |
| P1-09 | Производительность: согласованные p50/p95 SLO на репрезентативной копии; склад и `/me/counters` не хуже принятого порога. | K2 | performance smoke | не измерялось | **EXCLUDED** из preview · владелец: qa · срок: до stable |
| P1-10 | Scope freeze: C284, mobile, passports/PDM, finance и document flows помечены IN/OUT; незавершённое не рекламируется. | K1 → OWNER | `TRIAGE-2026-12-01.md` | черновик IN/OUT готов; ждёт владельца | **PARTIAL** · владелец: OWNER · срок: подтвердить OUT |
| P1-11 | OpenAPI/API contract синхронизирован с exact build для публичных маршрутов; query/response/errors/idempotency описаны. | K2 | `openapi:export` + diff | не экспортировался | **EXCLUDED** из preview · владелец: backend · срок: до stable |
| P1-12 | Rollback rehearsal: код откатывается, data migration compatibility проверена отдельно. | K2/K3 | isolated release lab | не выполнялось | **EXCLUDED** из preview · владелец: deploy · срок: до stable |
| P1-13 | P1 без PASS имеет владельца, срок и явное решение: исключить scope / принять риск / блокировать. | K3 + OWNER | эта таблица + REPORT | владельцы/сроки/EXCLUDED проставлены | **PARTIAL** |

## P2 — важные улучшения, не блокируют ограниченный preview при явном учёте

| ID | Проверка и критерий | Модель | Результат |
|---|---|---|---|
| P2-01 | ESLint warnings: посчитать 227 известных, отделить новые от baseline, запретить рост. | K0/K1 | **PASS** на `e21c0a43` (227/0); на `6b687225` не переснималось (deps-only) |
| P2-02 | Унифицировать README, compose и `.env.example` по портам/CORS/локальному запуску. | K1 | docs diff |
| P2-03 | Сократить API/documentation drift; экспортировать OpenAPI из build. | K2 | contract backlog |
| P2-04 | Mobile matrix 390px/desktop, обе темы, формы, uploads, PDF. | K1 + OWNER | UI-REVIEW · mobile OUT |
| P2-05 | Проверить generated artifacts/dist/PDM output и воспроизводимость сборки. | K0/K2 | artifact manifest |
| P2-06 | Проверить логирование: нет паролей, токенов, form bodies; retention и доступ к IP/username telemetry. | K2/K3 | security note |
| P2-07 | Проверить повторяемость idempotency для файлов, платежей, документов и web retry. | K2 | **PASS** · `c287-idempotency.e2e-spec.ts` в main (`f8795afc`) · [CODEX-P2-07-REPORT](CODEX-P2-07-REPORT.md) |
| P2-08 | Сформировать короткий release manifest: SHA, image digest, migrations, routes, fixtures, known limitations. | K1 | manifest |

## Распределение запусков по мощности

### K0 — быстрая модель, можно запускать часто

P0-01, P0-03, P0-04, P0-05, P2-01, P2-05. Только механический результат и exit code; не делать выводы о безопасности.

### K1 — локальная качественная модель

Сверка REPORT/PLAN/PRODUCT, scope freeze, документация, API/UI drift, сортировка журналов и подготовка release manifest. Все выводы сверяет координатор.

### K2 — средняя инженерная модель

P0-02 (первичный dependency review), P0-10, P1-01/03/05/06/08/09/11/12, targeted tests и план исправления. Не принимает production risk.

### K3 — сильная модель

P0-07/08/09/11 и P1-04/07/13, security/data-loss/auth/RBAC/concurrency, спорные advisories и финальная независимая рецензия. Не меняет production без владельца.

### OWNER — только человек

Доступы, firewall, backup custody, выбор scope, принятие риска, разрешение restore/production действий и финальное GO.

## Порядок повторного запуска

1. Новый SHA → начать с P0-01; старые PASS считать устаревшими для изменённых областей.
2. Сначала K0, затем K1; после их evidence — K2; P0/P1 security и data-loss — K3.
3. Независимые пункты запускать параллельно, но не запускать две модели на одной изменяющейся зоне.
4. Каждый запуск дописывает `REPORT.md`: дата, SHA, пункт, модель, команда, exit code, evidence, следующий пункт.
5. При FAIL P0/P1 создать отдельное ТЗ в `docs/crew/Cxxx-…/`; не чинить в рамках аудита без поручения.
6. Перед стабильным выпуском координатор сверяет все evidence и ставит `GO`/`NO-GO`; preview маркируется отдельно.
