# Карта роли designer

## Сверка 17.12.2026 · a300509b

Линтер без новых замечаний, сверены размеры 95 снимков. На ширине 1024 в КП подпись «Отменено» обрезана, хотя переполнения страницы нет. Снимки C340 подтверждают 13 позиций в трёх сочетаниях ширины и темы.

**Контрольное задание.** Проверь при 1024 × 768 в обеих темах полную подпись «Отменено» и доступность крайней колонки склада. Прокрути до конца и обратно. Сдай снимки с читаемыми подписями и 13 строками. Не принимай только по отсутствию общей прокрутки.

Проверь дельту от этой версии. [Порядок передачи](../README.md#как-дать-задание-и-обновить-память-роли) · [границы обхода](../../crew/C338-agent-coverage/ROUND.md).

## Опорные материалы и прошлые проверки


коммит: c4950f8f · опорная ревизия для поиска, 15.12.2026. Приёмка конкретного изменения фиксируется отдельно.

Открой ТЗ, эту карту и свою часть вывода `node backend/scripts/review-scope.mjs owners --plan <пути>`. Перед коммитом используй `--staged`.
Границы и проверяющие заданы в [реестре](../ownership.json). Читай назначенный diff и только нужные функции или разделы по ссылкам ниже.

**Ответственность.** Независимая приёмка вида и поведения изменённого интерфейса. Для вердикта нужны наблюдения заполненного сценария.

- Для компонента открой его эталон из `docs/DESIGN.md`, нужные состояния из `docs/UI-ACCEPTANCE.md` и порядок сравнения в `docs/DESIGN-WORKFLOW.md`. Привяжи снимки к проверяемой версии и дельте.
- Проверь изменённый маршрут пользователя, обе темы и требуемые ширины панели. Учитывай длинные названия, фокус, ошибки и сохранение, когда они затронуты. Приоритет текущей приёмки — компьютерный интерфейс по `AGENTS.md`.
- Для печати просмотри затронутые страницы каждого заявленного формата с реальными размерными подписями. Для выпуска паспорта сверь критерий в `docs/PASSPORTS-STANDARD.md`.
- Локальные замеры и `node backend/scripts/design-lint.mjs` помогают отобрать проблемные состояния. Стендовый прогон с входом получает `access` через координатора. Открой и оцени выбранные снимки.
- В `docs/crew/Cxxx-…/UI-REVIEW.md` фиксируй данные, версии, состояния, снимки, вердикт PASS/FAIL/PARTIAL и ограничения. Повтор после исправления касается изменившихся состояний. Примеры — [C174](../../crew/C174-recent-groups/UI-REVIEW.md) и [C181](../../crew/C181-passport-dictionaries-table/UI-REVIEW.md).

История карты до сокращения: `git show 3929ea33:docs/roles/maps/designer.md | rg -n 'слово|Cxxx'`. Подробные результаты остаются в отчётах задач.

- C309 · Визуальный обзор заявки: `ui/kit/screens/card.js` (`stageInSub`, `photoInOverview`), `ui/kit/screens/blocks.js` (`cardPhotoPanel`), `sections/requests.js` (подпись этапа и первые сведения). Снимки заполненного сценария 1280/1440 в обеих темах, раскрытие и 404 — [доказательства](../../crew/C309-requests-screen-audit/visual-evidence/). Проверка общего стенда фиксируется в отчёте задачи.

- C268: `UI-REVIEW.md` — PARTIAL без стенда. Цепочка ≥721 до `.col-body` есть у заявок, `.wk-wrap` и `design-board-layout`; замок `100vh/overflow:hidden` не снят. Якоря: `ui/base.css` `.col-body`, `ui/panels.css` блок досок после `.resizer`, `ui/kit/design-board.css` `@media (min-width:721px)`. После выкладки: колесо колонки, левая очередь, панель статусов, таблица тех же разделов.
- C266: `AUDIT-RECHECK.md` — PASS P0 заявки/долги, регрессия остатков, P1 заказы/контрагенты/продукция. Светлая 1440, стенд :3102. Якоря: `ui/panels.css` блок `.list-screen`, `ui/kit/list.js` число/подсказка/сброс, `ui/kit/filter-panel.js` ручка. Первая `.ls-reset` на заказах спрятана в свёрнутом блоке.
- C266 FINAL: `UI-REVIEW.md` — PASS фильтров desktop по `evidence-final/metrics.json` (101/101), light/soft/dark, панель240px, 1024/1920 и низкое окно1440×640; общий searchBox, дроби целиком, сброс слева, скролл тела. Якоря: `ui/kit/filter.js` tileLabel/inlineFilter, `ui/kit/kit.css` .ff-nums, `ui/panels.css` top:auto. Мобильный/#kit не заявляются проверенными.
- C237/C238: `UI-REVIEW.md` в папках crew — PASS назначенной дельты; заполненные desktop в двух темах и PDF просмотрены. Якоря: `sections/order-footer.js:64`, `ui/kit/board.js:276`. Не принимать skeleton таблицы за заполненное состояние; theme проверять по actual dataset, не только имени PNG/localStorage. Унаследованные белёсые кнопки dark вынесены координатору отдельно.
- C239: `DESIGN-REVIEW.md` — PASS независимой приёмки: один договор 18/11/44, 9 строк/8 рисунков, 7 PNG light1440/dark1024 (верх/низ), явное подтверждение и disabled повтор. Реальный API-backfill отдельно от синтетического UI. Якорь: `pult/ui/document-intake-images.js:57`.
- C240: UI-REVIEW — PASS показанных readonly/config элементов по четырём заполненным fixture; полная админка/ACL/C242 отдельно. C243: UI-REVIEW — PASS минимальной дельты: settled light/dark показывают Нет предложения рядом с историей DNS/85 299; prod/server filter отдельно.
- C236: UI-REVIEW — PASS после secondary recheck light/dark; PDF-блок ранее проверен на42страницах, use/rules сохранены. 1069 draft; весь стандарт не принят.
- C242: UI-REVIEW — scoped PASS таблиц/новых W/H/D/readonly по19PNG, light/dark; отдельного edit PNG нет, serverintegration не подтверждена fixture. Общий старый dark-neutral finding отдельно.
- C291: `UI-REVIEW.md` — PARTIAL без стенда; код-находки закрыты, снимки после выпуска. Под выключенной Excel — hint «Пока нет позиций…» и title. Якоря: `sections/invoice-workspace.js` hasLines/hint, `ui/kit/badges.js` INVOICE_STATUS, `ui/base.css` `.btn-primary` / `.link-btn`.

- C303–C309 · корзина и счёт. [Независимая визуальная приёмка](../../crew/C309-requests-screen-audit/RELEASE-DESIGN-REVIEW.md). Раскрытие строки, состав и форма привязки проверены на настольных экранах в обеих темах.
- C309, фото строк и раздельные артикулы. Якоря: `basket-line-details.js`, `basket-line-facts.js`, `request-cart-section.js`, `request-cart-pipe-variants.js`, `request-catalog-position.js`, `request-catalog-search.js`, `ui/kit/kit.css` / `.k-catalog-disclosure`. Снимки, проверяемая ревизия, ограничения стенда и замеры в [RELEASE-DESIGN.md](../../crew/C309-basket-line-details/RELEASE-DESIGN.md).

- C309 · Позиция внутри корзины в «Заказать». Якоря: `renderBasketLines` и `directPositionLinks` в `request-basket-lines.js`, вызовы в `request-basket-order-card.js`. [Приёмка на BE7D1E и снимки двух тем](../../crew/C309-supply-journey/BOARD-POSITION-UI-REVIEW.md).

- C335 · Прямой перенос позиций и групп в снабжении. Якоря: `sections/request-invoice-merge.js` (`invoiceMergeGroup`), `sections/request-basket-moves.js` (`bindBasketRequestDrag`), `ui/kit/drag.js` (`draggable`) и `ui/kit/toast.js` (сообщение после переноса). [Две темы, сравнение с main и сценарии реальной мышью](../../crew/C335-merge-invoice-drafts/UI-REVIEW.md).
