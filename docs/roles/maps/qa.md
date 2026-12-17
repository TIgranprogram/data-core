# Карта роли qa

## Сверка 17.12.2026 · a300509b

На f778d35a зафиксированы 153 набора E2E и 1 299 тестов. При сверке a300509b повторены 6/6 C339. Журнал и E2E принадлежат QA, пользовательский тест проверяется отдельно от кода автора.

**Контрольное задание.** Для таблиц КП сохраняй пример двух строк № 9 с разными фото. После отбора и возврата сверь содержимое, увеличение, Escape, отсутствие второй загрузки и записи. Одного запроса к URL недостаточно.

Проверь дельту от этой версии. [Порядок передачи](../README.md#как-дать-задание-и-обновить-память-роли) · [границы обхода](../../crew/C338-agent-coverage/ROUND.md).

## Опорные материалы и прошлые проверки


- C309 · Источники фотографий. `tools/logs/c309-photo-source-live.mjs:175` штатный upload материала, `:214` отдельное фото заявки, `:243` проверка загруженного URL, `:403` замена и снятие. [PHOTO-QA](../../crew/C309-basket-line-details/PHOTO-QA.md). Коммит: база `9be56d07`; сквозной прогон ожидает окончательную сборку.

- C309 · Исходная корзина из двух счетов. `tools/logs/c309-invoice-origin-live.mjs:145` штатное создание учебной партии, `:200` сверка состава, `:225` перезагрузка, `:239` неизменность GET. [BASKET-ORIGIN-QA](../../crew/C309-draft-invoice-lines/BASKET-ORIGIN-QA.md). Коммит: база `f28c3078`, стендовый прогон ожидает окончательную сборку.

- C309 · Состав черновика. `tools/logs/c309-draft-invoice-lines-live.mjs:296` отмена и повтор, `:335` добавление, `:365` устаревшие запросы, `:380` reload. [QA-REPORT](../../crew/C309-draft-invoice-lines/QA-REPORT.md). Коммит: база `f28c3078` плюс рабочая дельта C309.

- C307, корзины в трёх колонках: `tools/logs/c307-qa-board.mjs:151`, `:285`, `:321`, [UI-REVIEW](../../crew/C307-basket-board-return/UI-REVIEW.md). Chromium 4/4, карандаш 36 × 36 px, раскрытие по шапке и свободной области, сохранение состояния после перезагрузки. Коммит: `747b91b8` плюс рабочая дельта C307.


- C284, только история — `backend/test/e2e/c284-source-history.e2e-spec.ts`, граница 15/16 ноября, сверка строк, дубли и сохранение фактов. Выбор в реестре — `backend/pwa/sections/c284-import-board-browser.test.mjs`.
- C284, оплата после получения на объект. Регрессия: `backend/test/e2e/supply-invoices.e2e-spec.ts:311`. Исходный ответ 400, с исправлением 47/47 тестов. Коммит: 2fd215fb плюс правка перехода и теста. Проверка: 03.12.2026.

- C280, каталог металлопроката: `backend/pwa/sections/c280-request-cart-browser.test.mjs:127`. 17/17 сценариев в Edge. На перечитанном каталоге видны 414/414 материалов Дипос. Снимки `docs/crew/C280-request-cart/evidence/metal-families.png` и `metal-families-dark.png`. Проверенная база, коммит: e8ea7ba5 плюс рабочие изменения каталога.

- C271/C272: критерии `docs/crew/C271-worker-stock-context/QA-PLAN.md:5`, backend full, SHA и нагрузочная проверка `docs/crew/C271-worker-stock-context/QA-REPORT-C271.md:5`. Backend e2e `backend/test/e2e/worker-stock-context.e2e-spec.ts:90`, `:127`, `:156`. Опорный коммит: `6a13c176`. Финальная UI-приёмка после freeze.

коммит: 831b89c1 · база проверки iLogic, 28.11.2026; проверен индекс с изменениями импорта.

Открой ТЗ, эту карту и свою часть вывода `node backend/scripts/review-scope.mjs owners --plan <пути>`. Перед коммитом используй `--staged`.
Границы и проверяющие заданы в [реестре](../ownership.json). Читай назначенный diff и только нужные функции или разделы по ссылкам ниже.

**Ответственность.** Критерии приёмки, корректность тестов и фикстур, риск регрессии на стыках, достоверность журнала. Для изменения выбери самую дешёвую проверку, которая действительно воспроизводит отказ.

- Серверный unit из `backend/`: `npx jest --runTestsByPath <путь-к-spec> --runInBand`. Клиентский Node-тест из корня: `node --experimental-vm-modules --test <путь-к-test.mjs>`. Серверные e2e — `backend/test/e2e/`, конфигурация — `backend/test/jest-e2e.json`.
- Перед e2e сверь выделенную одноразовую Mongo rs0 и допустимое имя БД в нужном тесте. Пример — `assertC170TestDatabase` в `backend/test/e2e/c170-passport-source.e2e-spec.ts`. Для сценариев файлов проверь изолированный каталог загрузок. Отсутствие подходящей среды фиксируй как SKIP с причиной.
- Для гонки, повтора запроса, старой записи или сбоя посередине тест должен наблюдать сохранённое состояние. Примеры проверок очереди — [C176](../../crew/C176-product-identification-queue/QA-REPORT.md), изоляции файловой очереди — [C169](../../crew/C169-local-document-intake/QA-REPORT.md).
- `docs/TEST-LOG.md` содержит итог общего прогона. Для адресной проверки достаточно команды, набора данных, количества прошедших/пропущенных тестов и результата в отчёте задачи.
- Владелец кода может добавить локальную регрессию. Новую постоянную блокировку передай архитектору с примерами пропуска и отказа. Визуальный вердикт по снимкам даёт дизайнер.

- C233: защита создания заказчика и подтверждения — `tools/document-intake/c233-customer-qa.test.mjs:38`; неполные текстовые таблицы — `tools/document-intake/c233-print-layout-qa.test.mjs:14`. Итоги и границы: [QA-REPORT](../../crew/C233-live-intake-control/QA-REPORT.md).
- C237: различие договора/заказа в PDF — `backend/src/modules/salesorders/production-orders.pdf.spec.ts:25`, генератор/default — `order-pdf.spec.ts:32` того же модуля; UI — `backend/pwa/sections/c237-contract-labels.test.mjs:20`. Изолированные Mongo-команды и ограничения: [QA-COMMANDS](../../crew/C237-contract-order-labels/QA-COMMANDS.md).
- C239: рисунки 8→9/повтор пятой привязки — `tools/document-intake/c239-images-qa.test.mjs:100`, `:122`; выбор договора без POST/N+1/100 headers — `:134`; UI-фикстура — `pult/test/ui-document-intake-images.fixture.mjs:1`. [QA и границы](../../crew/C239-intake-document-images/QA-REPORT.md).
- C240/C242: настоящие HTTP role/reset/scopes — `backend/test/e2e/c240-stock-views.e2e-spec.ts:38`; global paging/zero/cache — `backend/test/e2e/c242-stock-catalog-http.e2e-spec.ts:62`, `:131`. Оба запускаются на отдельной `datacore-test-c240-c242`; expected union — `docs/crew/C242-stock-section-order/qa/full-plan-union.json`.
- C241 P2: `backend/src/modules/product-passport/passport-inventor-installation-choice.spec.ts:191` и `backend/test/e2e/passport-import.e2e-spec.ts:482`, `:491`, `:496`; независимые40unit/34HTTP — [QA](../../crew/C241-inventor-installation-choice/QA-REPORT.md).

История карты до сокращения: `git show 3929ea33:docs/roles/maps/qa.md | rg -n 'слово|Cxxx'`. Подробные результаты остаются в отчётах задач.
- C236/240/241/242 full run02: `docs/crew/C236-trainer-exercise-instructions/qa/run02/run-full.ps1:1`; exact111-suite union и источникSHA — `run02/full-summary.json:1`; QA HTTP stale single→multiple no-write — `backend/test/e2e/c242-stock-catalog-http.e2e-spec.ts:62`. Полный FAIL stockscope не скрывать: `backend/test/e2e/stock-scope.e2e-spec.ts:160`, `:180`, `:229`, `:251`. Карта обновлена, коммит:36bdd4dc.
- C242 SM6 контракт существующих нулей — `backend/test/e2e/stock-scope.e2e-spec.ts:190`; адресный beforeAll-timeout не считать приёмкой assertions: `docs/crew/C236-trainer-exercise-instructions/qa/SM6-REPORT.md:1`. Карта обновлена, коммит:36bdd4dc.
- C236 release run04: Swagger real-schema — `backend/src/modules/role/stock-views.swagger.spec.ts:1`; порядок/блокировки orchestration — `docs/crew/C236-trainer-exercise-instructions/qa/run04/run-release.ps1:1`; Гант timeout сохранять как FAIL до причины — `backend/test/e2e/order-line-plan.e2e-spec.ts:100`. Карта обновлена, коммит:18ef2ec5 (опорный HEAD; staged runtime определяется SHA).

- C236/240/241/242 FINAL run05 ✅405unit suites/4167tests +111e2e suites/914tests: `docs/crew/C236-trainer-exercise-instructions/qa/QA-REPORT.md:1`, точныйunion/SHA/T26setuphistory — `qa/run05/full-summary.json:1`; finalsourceSHA — `qa/run05/final-source-sha256.json:1`; uniqueT26driver — `qa/run05/run-full.ps1:1`. Runtime regression anchors: `backend/src/modules/order-line-plan/work-schedule-session.spec.ts:1`; count HTTP no-write — `backend/test/e2e/c242-stock-catalog-http.e2e-spec.ts:62`; SM6 — `backend/test/e2e/stock-scope.e2e-spec.ts:190`. Карта обновлена, коммит:18ef2ec5, финальная source-истина — SHA, не staging.
- C244 фото строки: реальный HTTP priority/switch/archive — `backend/test/e2e/c244-order-product-photo.e2e-spec.ts:32`; постоянные1/100→5batch-запросов — `backend/src/common/product-photos.spec.ts:70` (unit, неHTTPcommandcounter). Полный112/918+406/4175: `docs/crew/C244-order-product-photo/QA-REPORT.md:1`, dynamic union/sourceSHA — `qa/full-summary.json:1`; ownedUIfixture+2темы — `tools/logs/c244-order-photo-browser.mjs:1`, дизайнер `docs/crew/C244-order-product-photo/UI-REVIEW.md:1`. Карта обновлена, коммит:f6b35fc5; final staged bytes определяет SHA.

- C245 authremember pending: pult/test/document-intake-remember.test.mjs — fake auth/store/URL/binding/failure regressions; pult/test/ui-document-intake-remember.fixture.mjs — реальный UI сsynthetic transport. Последний128NodePASS не включает позднийAPIoffline/logout; UIoffline/logout FAIL сохранён в docs/crew/C245-pult-remember-login/QA-REPORT.md:1. Во время реального разбора пользователя source/filewatch не менять; продолжить после root freeze. Карта обновлена, коммит:bc10c3fe (runtime истинаSHAвQAотчёте).
- C245 FINAL authremember: `pult/test/document-intake.test.mjs:117` — actualCurrentUserDPAPI artificialdata local/prod; `pult/test/document-intake-remember.test.mjs:136` — storedbinding, `:163` — protect/atomicfail, `:192` — offlineLogout erase. UI source-fixture race fixes ожидание авторестора `pult/test/ui-document-intake.fixture.mjs:343`; actual4states×2themes evidence `docs/crew/C245-pult-remember-login/evidence/auth-ui/summary.json:1`; итог137Node+UI8/canonicalPASS — `docs/crew/C245-pult-remember-login/QA-REPORT.md:1`. Карта обновлена; финальные bytes — SHA `qa/final-summary.json`.

- C280: корзина в Chromium, XLSX и права — `backend/pwa/sections/c280-request-cart-browser.test.mjs:109`, `:156`; частичный ответ и повтор после перезагрузки — `:163`. [QA и снимки](../../crew/C280-request-cart/QA-REPORT.md). Карта обновлена, коммит:4bd23dd1 (опорный HEAD; проверено рабочее дерево).

- iLogic, полный прогон выпуска: docs/TEST-LOG.md:360; регрессии импорта: backend/test/e2e/passport-import.e2e-spec.ts:83.

- C291: учебный HTTP на `datacore-test-c291` (mongo:4.4) — `backend/test/e2e/c291-supply-workflow.e2e-spec.ts:48`; Excel и ссылка карточки — `backend/pwa/sections/c291-invoice-supplier-xlsx.test.mjs:5`, `backend/pwa/sections/c291-invoice-workspace-ui.test.mjs:106`. Итог: [ACCEPTANCE](../../crew/C291-supply-workflow/ACCEPTANCE.md). Chromium и файл ПРОММЕТИЗ не открывались. Карта обновлена, коммит: нет.

- C302: два исправления полностью оплаченного и полученного счёта, имя нового платежа и исторический снимок — `backend/test/e2e/supply-invoice-payments.e2e-spec.ts:45`, `:104`, `:112`; частичный приход — `backend/test/e2e/supply-invoices.e2e-spec.ts:273`. HTTP 59/59 на выделенной MongoDB 4.4.30. [Отчёт](../../crew/C302-received-invoice-supplier/REPORT.md). Карта обновлена, коммит: база d3b50481 плюс дельта C302.

- C309: независимый Chromium-повтор C307 9/9 и самостоятельного черновика 4/4. Тесты: `backend/pwa/sections/c280-request-cart-browser.test.mjs:2185`, `:3393`. Внешняя группа в старой версии C309 была по корзине и операции — `backend/pwa/sections/request-basket-order-card.js:138`. Текущая проверка идёт по счёту и поставщику после перезагрузки, без истории старых корзин. Коммит: база f28c3078 + рабочая дельта C309.

- C331: матрица меню PWA и админки `backend/pwa/core/c331-crm-navigation-browser.test.mjs:102`, прямые действия меню `:147`, админка и возврат `:161`. Строгий путь карты `backend/pwa/sections/atlas-model.test.mjs:27`. Итог 27/27, снимки в [TEST-LOG](../../crew/C331-remove-crm-links/TEST-LOG.md). Коммит: база `35e9936c` плюс дельта C331.
