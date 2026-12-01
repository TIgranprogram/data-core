# Pre-release readiness — полный независимый отчёт

> **Версия отчёта: ПОЛНАЯ.**
> Дата проверки: 2026-12-01. Репозиторий: `data-core`, ветка `main`, HEAD `c453df6e`.
> Метод: независимый read-only аудит исходников, конфигурации, release/backup-скриптов, документации и локальных проверок. Прод, секреты и реальные данные не читались; выкладка и изменение БД не выполнялись.
>
> Это расширенная версия ранее сохранённого `REPORT.md`: добавлены результаты локального typecheck/unit-прогона, состояние рабочей копии и технические evidence из compose/deploy-кода. Отчёт не означает, что production принят: доступ к production и полноценный browser/full E2E в этой сессии не подтверждались.

## 1. Итоговое решение

**GO/NO-GO: NO-GO для объявления стабильного pre-release без закрытия P0/P1 ниже.**

Кодовая база зрелая и имеет широкое покрытие тестами, но release-readiness ограничивается не отсутствием основной функциональности, а доказательствами эксплуатации и незакрытыми рисками данных:

- восстановление и внешний off-site backup должны быть доказаны свежим drill с артефактом;
- доступы и секреты production должны быть проверены/ротированы;
- защита от конкурентного редактирования нужна не только для одной сущности;
- нужен подтверждённый full E2E и smoke именно для выпускаемого SHA;
- бизнес-приёмка и данные паспортов/справочников должны быть отделены от технического релиза, но явно иметь критерии и владельца.

**Положительное:** локальный typecheck и полный unit-прогон прошли: `430` suites, `4399` tests, `0` failures. Это не заменяет E2E, browser-приёмку, restore-drill и production smoke.

## 2. Критические блокеры

### P0-1. Восстановление данных и off-site копия не доказаны

**Риск:** при потере VM/NAS можно получить длительный простой или неполное восстановление данных и файлов.

**Evidence:**

- предыдущий аудит фиксирует, что облачная/внешняя шифрованная копия не подтверждена: `docs/CONTROL.md:90`, `docs/crew/C283-project-reliability/REPORT.md:8`;
- `deploy/synology/backup.sh` создаёт Mongo dump и копию uploads, но сам по себе не доказывает доставку в независимое хранилище;
- `deploy/synology/restore-drill.sh` существует и проверяет counts во временной БД, однако свежий запуск на production в текущем аудите не выполнялся;
- retention backup и копирование на Windows описаны в `deploy/synology/README.md`, но должны быть проверены фактическим журналом/файлом, а не только документацией.

**До релиза:** выполнить restore-drill на копии последнего backup, проверить Mongo collections, uploads и ключевые бизнес-сущности; подтвердить независимое зашифрованное off-site-хранилище и хранителя ключа; сохранить backup id, drill log и `PASS`; проверить alert при пропуске cron/нехватке места/неполной копии.

### P0-2. Production-доступ и ротация секретов не подтверждены

**Риск:** компрометация административного доступа или невозможность быстро отозвать старый доступ.

**Evidence:**

- предыдущий аудит указывает на общий давний пароль `admin`: `docs/CONTROL.md:88,91`;
- шаблоны production правильно требуют секреты через env и не содержат рабочие значения: `.env.example`, `docker-compose.prod.yml`, `deploy/synology/config.env.example`;
- `backend/src/config/secret-validation.service.ts` проверяет слабые/placeholder-секреты, но это не доказательство, что фактический production secret уже ротирован.

**До релиза:** сменить/подтвердить уникальный admin password; проверить уникальность и случайность JWT, Mongo credentials и keyfile; проверить процедуру ротации без недопустимой потери сессий; подтвердить Mongo least privilege, loopback bind и отсутствие секретов в логах. Сохранить только обезличенное подтверждение даты и ответственного.

### P1-1. Конкурентное редактирование покрывает не все критичные сущности

**Риск:** изменения одного сотрудника могут молча перезаписать изменения другого.

**Evidence:** `docs/CONTROL.md:89` и предыдущий аудит фиксируют, что CAS/version есть у позиции заказа, но не у договоров, заявок и шапки счёта. Наличие `backend/src/common/mongoose/optimistic-lock.plugin.ts` не означает, что все `findOneAndUpdate/updateOne/updateMany` реально проверяют версию.

**До релиза:** определить перечень критичных сущностей; добавить `rev`/`__v` в DTO и условие обновления либо version-aware save; возвращать стабильный `409`; добавить e2e на двух параллельных редакторов для заявок, заказов, договоров, счётов и финансовых операций.

## 3. Серьёзные пробелы pre-release

### P1-2. Нет подтверждённого полного E2E для текущего release SHA

Есть release-gate и сценарии полного E2E: `deploy/synology/preflight.sh`, `deploy/synology/lib/full-e2e.mjs`, `deploy/synology/full-e2e.test.mjs`, а также локальное правило в `docs/roles/tz/RELEASE-GATE.md`. Это сильная основа.

Но в текущей сессии не выполнялись Docker/full E2E, browser-приёмка и production smoke. Предыдущий отчёт также фиксирует, что финансовая сверка C279-ФИН заблокирована отсутствием реального завершённого заказа: `docs/crew/C283-project-reliability/REPORT.md:7,11`.

**До релиза:** прогнать full E2E на QA-копии, включая auth/RBAC, загрузки, PDF, финансовую цепочку, rollback smoke и проверку `version.json`; сохранить отчёт, привязанный к SHA.

### P1-3. Приёмка UI и ролей не полностью доказана

`docs/UI-ACCEPTANCE.md` правильно требует PASS/FAIL/PARTIAL, реальную фикстуру, обе темы, узкие ширины, заполненные формы, ошибки и сохранение данных. Однако наличие правил не является доказательством выполнения.

Предыдущий отчёт указывает, что обход стенда не нажимает каждую кнопку, а PDF и полная матрица ролей требуют отдельных проверок (`docs/CONTROL.md:92`).

**До релиза:** составить матрицу ролей × критичных сценариев и пройти её на обезличенной QA-копии; сохранить `UI-REVIEW.md` с SHA, viewport, fixture, результатом и снимками изменённых состояний.

### P1-4. Скорость не соответствует целевому порогу

Предыдущие измерения: склад около `3,2 с`, `/me/counters` около `3,7 с` при цели `<1 с` (`docs/CONTROL.md:12`). Это не обязательно блокер ограниченного preview, но блокер обещания «готово для ежедневной работы».

**До релиза:** зафиксировать SLO pre-release, измерить p50/p95 на репрезентативной копии, определить known limitations и включить performance smoke.

### P1-5. Бизнес-данные и незавершённые пользовательские цепочки

В исходном `REPORT.md` отмечены незавершённые P1-задачи C284 по документообороту: счета, договоры, ошибки — «на проверке», пилот заблокирован (`starozhil/PLAN.md:830-845`). Если C284 входит в scope — **NO-GO**; если не входит — исключить его из scope и не рекламировать эти возможности.

Ранее также зафиксированы неполные данные паспортов и зависимость от ручных процедур PDM (`docs/crew/C070-passports-kp-focus/PASSPORTS.md`, `docs/crew/C028-passport-funnel/ANALYSIS.md`). Нужно отделить «ядро работает» от «все бизнес-объекты готовы».

## 4. Сильные стороны

- Подробно описаны архитектура и эксплуатация: `README.md`, `deploy/synology/README.md`, `docs/CONTROL.md`, `docs/UI-ACCEPTANCE.md`.
- Production compose использует Mongo auth, keyfile, replica set и bind Mongo на loopback: `docker-compose.prod.yml`.
- Production secrets передаются через environment и не зашиты в compose; `.env.example` содержит пустые значения.
- Есть health/readiness, Docker healthcheck, release preflight, smoke, rollback и release tagging.
- Есть rate limiting/throttling, JWT/refresh tokens, audit и secret validation в коде.
- Тестовое покрытие широкое: unit, e2e, PWA, upload/path-safety, auth/RBAC, backup/deploy и domain tests.
- Локальные проверки этой сессии: `cd backend && pnpm typecheck` — **PASS**, exit 0; `cd backend && pnpm test -- --runInBand --silent` — **PASS**, `430/430` suites, `4399/4399` tests, `0` failures, около 114 секунд.

## 5. Что не считать закрытием рисков

- Unit PASS не доказывает Mongo replica set, Docker image, nginx `/db/`, tunnel, browser UI или production data.
- Наличие `restore-drill.sh` не доказывает регулярный запуск и восстановимость backup.
- Наличие `preflight.sh`/`release.sh` не доказывает, что последний релиз прошёл все ворота; нужен журнал конкретного SHA.
- Тестовые секреты в `backend/test/setup/*` не относятся к безопасности production.
- Рабочие изменения, не относящиеся к аудиту, нельзя автоматически включать в release commit.

## 6. Состояние рабочей копии

На момент аудита `git status` показал `main...origin/main` и незакоммиченные/неотслеживаемые изменения, среди них:

- `docs/crew/C044-external-routine/PROMPT.md` — modified;
- `docs/crew/C280-request-cart/METAL-CATALOG.md` — modified;
- `docs/crew/C280-request-cart/METAL-CHECKLIST.md` — untracked;
- `docs/crew/C284-document-routing/INVOICE-RETRY-CHECK.md` — untracked;
- `docs/crew/pre-release-readiness/REPORT.md` и этот полный отчёт.

Это не дефект приложения само по себе, но release-gate должен остановить выкладку, пока не определено, какие изменения принадлежат конкретному выпуску.

## 7. План закрытия

### Gate A — данные и доступы

- [ ] свежий backup;
- [ ] restore-drill на изолированную БД с PASS-артефактом;
- [ ] проверка off-site копии и recovery key ownership;
- [ ] ротация admin/JWT/Mongo/keyfile или документированное подтверждение актуальности;
- [ ] проверка least privilege и отсутствия секретов в логах.

### Gate B — целостность данных

- [ ] CAS/version для критичных сущностей;
- [ ] e2e двух конкурентных редакторов;
- [ ] soft-delete/restore, idempotency и повторная отправка файлов/платежей;
- [ ] миграционный план и rollback для текущих данных.

### Gate C — выпуск

- [ ] чистая рабочая копия или явно выделенный release commit;
- [ ] typecheck, unit, lint;
- [ ] full E2E на QA-копии;
- [ ] browser/UI acceptance по критичным ролям;
- [ ] preflight → backup → release → health → smoke → version check → post-check;
- [ ] rollback rehearsal;
- [ ] release tag и журнал с SHA.

### Gate D — scope

- [ ] список функций в pre-release;
- [ ] список исключённых функций, включая C284 если не готов;
- [ ] владелец и критерий для каждой P1;
- [ ] опубликованные ограничения по скорости и наполнению паспортов.

## 8. Дополнительные findings независимой проверки

### P0-3. Dependency audit должен быть обязательным release gate

Независимый security-аудит сообщил результат `pnpm audit --prod --json`: **3 critical, 34 high, 26 moderate, 5 low** в production dependency tree. В качестве примеров указаны `cross-spawn 7.0.6`, `glob 10.4.5` и `mongoose 8.24.1` с advisories, требующими проверки применимости.

Это сообщение получено от отдельного аудитора и не было повторно запущено в текущей сессии, поэтому считать CVE подтверждёнными безоговорочно нельзя. До релиза нужно:

- повторить `pnpm audit --prod --json` на текущем lockfile;
- проверить advisories и их applicability к фактическому runtime;
- обновить исправленные версии (`cross-spawn`, `mongoose` и транзитивные пакеты) с тестами совместимости;
- зафиксировать разрешённые исключения с владельцем и сроком.

При подтверждении critical/high уязвимостей статус — **NO-GO** до исправления или формального принятия риска.

### P1-6. Публичная публикация backend-порта и TRUST_PROXY

Аудитор указал на `docker-compose.prod.yml`: backend опубликован как `3001:3000`, без явной привязки к `127.0.0.1`, а `TRUST_PROXY` имеет production default `1`. Это опасно, если порт доступен извне или перед ним нет гарантированного proxy, очищающего `X-Forwarded-For`: IP-based throttling и audit logging могут быть искажены.

Нужно подтвердить фактическое firewall/nginx-состояние. Если прямой доступ не требуется, привязать порт к loopback и оставить внешний доступ только через доверенный reverse proxy. Если требуется прямое прослушивание — документировать firewall и настроить доверенные proxy hops; не принимать `TRUST_PROXY=1` как универсальный default.

### P1-7. CI не является достаточным quality gate

`.github/workflows/project-guard.yml` устанавливает зависимости и запускает `tools/project-guard.mjs`, но не вызывает backend `typecheck`, `build`, `test`, `test:e2e`, Docker build или production smoke. Локально typecheck и unit зелёные, однако зелёный GitHub workflow сам по себе не доказывает собираемость и интеграционную готовность релиза.

До релиза добавить required checks минимум для typecheck, build и unit; отдельный QA job — для Mongo-backed E2E и Docker build; release job — для smoke и проверки SHA/version.

### P1-8. Миграции и data compatibility не встроены в release flow

В репозитории есть миграционные и индексные скрипты (`backend/scripts/incomes-payments-migrate.js`, `migrate-passport-status.js`, `ensure-indexes.js`), но в `deploy/synology/release.sh` нет общего обязательного этапа: определить миграции → применить идемпотентно → проверить результат → только затем переключать код.

Нужны migration manifest, совместимый порядок expand/contract, backup перед изменением данных, проверка индексов и документированный rollback данных. Откат Docker-кода не откатывает уже применённую миграцию.

### P1-9. Наблюдаемость и операционные цели не доказаны

Аудит не нашёл подтверждённых metrics/alert rules/on-call evidence; Sentry подключается только при наличии DSN. `/api/health/ready` проверяет доступность Mongo, но не гарантирует свежесть backup, свободное место или состояние off-site-копии.

До стабильного релиза определить RPO/RTO, ответственного on-call, retention и alert thresholds; добавить или документировать метрики ошибок/latency/backup age/disk; проверить тестовым событием доставку alert.

### P2. Дополнительные несоответствия scope и документации

Независимый product-аудит подтверждает необходимость scope freeze:

- `docs/PRODUCT.md` содержит незавершённые и расходящиеся с кодом сценарии;
- `docs/ARCH-PLAN.md` отмечает неполноту OpenAPI относительно контроллеров;
- mobile acceptance явно отложена в `docs/UI-ACCEPTANCE.md`, хотя продуктовая документация описывает phone support;
- документация локальных портов в `README.md`, `docker-compose.yml` и `.env.example` требует унификации.

До выпуска нужен короткий release manifest: входящие функции, исключённые функции, миграции, обязательные роли/сценарии, известные ограничения и точный SHA.

## 9. Рекомендация

Не объявлять приложение стабильным pre-release до закрытия **Gate A**, **Gate B** и **Gate C**, а также повторной проверки dependency audit и сетевой конфигурации. Ограниченный preview возможен только после Gate A, для ограниченной группы пользователей и с исключёнными финансовыми/документооборотными сценариями.

После выполнения gates повторить аудит по конкретному release SHA и заменить статус на `GO` только при наличии доказательств: restore PASS, security/access confirmation, dependency audit decision, CAS e2e PASS, full E2E PASS, UI acceptance PASS и production smoke PASS.
