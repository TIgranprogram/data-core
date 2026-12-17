# Карта роли frontend

## Сверка 17.12.2026 · a300509b

Вход в проекты находится в `sections/offers.js`. В галерее `stock-types.js` и `stock.js` согласуют короткий тип. Прошли 6/6 C339 и проверка 530 импортов. На подменах старый проект без шаблона получает признак изменения без ввода.

**Контрольное задание.** Проверь в браузере отмену после задержки шаблона и повтор после отказа. Без ввода не должно быть предупреждения и PATCH. Изменённую до ответа наценку нельзя потерять. Передай менеджеру и дизайнеру оба случая с сохранённым шаблоном и без него.

Проверь дельту от этой версии. [Порядок передачи](../README.md#как-дать-задание-и-обновить-память-роли) · [границы обхода](../../crew/C338-agent-coverage/ROUND.md).

## Опорные материалы и прошлые проверки


коммит: f70cfc09 · C272 от 26.11.2026, опора C271. Коммит C271 фиксирует координатор после приёмки.

Открой ТЗ, эту карту и свою часть вывода `node backend/scripts/review-scope.mjs owners --plan <пути>`. Перед коммитом используй `--staged`.
Границы и проверяющие заданы в [реестре](../ownership.json). Читай назначенный diff и только нужные функции или разделы по ссылкам ниже.

**Ответственность.** Клиентское поведение, «Рабочее место», админка и регрессии изменённого экрана. Вид и удобство в заполненном сценарии проверяет дизайнер.

- `backend/pwa/main.js` — вход и маршрутизация. `backend/pwa/sections/` — сценарии разделов; `backend/pwa/ui/kit/` — общие компоненты; `backend/admin/` — админка. Перед созданием компонента найди существующий шаблон по `docs/DESIGN.md` §3.1 и в atlas.
- C331: [«Настройки»](../../../backend/pwa/main.js#L333) и [обратный переход из админки](../../../backend/admin/index.html#L56). Группа «Система» появляется при доступном «Администрировании». Историческую CRM не добавлять в рабочую навигацию. [ТЗ](../../crew/C331-remove-crm-links/TZ.md).
- Для пути «сохранить → продолжить» проверь обработчик и назначение перехода. Пример — `backend/pwa/ui/kit/card.js` и `backend/pwa/sections/passport-tree.js`, [C175](../../crew/C175-passport-description-next-step/AFTER-SAVE-REVIEW.md). Для таблиц наследуемых значений — [C181](../../crew/C181-passport-dictionaries-table/REPORT.md).
- C287 P1-03. Срок ожидания тела задаёт [клиент API](../../../backend/pwa/core/api.js). [Карточка](../../../backend/pwa/ui/kit/card.js) сохраняет ввод при неизвестном результате записи. Для проверки и ручного повтора нужен явный контракт формы на свежее чтение и защиту исходного значения. [Проверка заявки](../../crew/C287-pre-release-readiness/evidence/response-body.md).
- Запусти тест затронутого компонента. Пример для карточки: `node --experimental-vm-modules --test backend/pwa/ui/kit/card.test.mjs`. При изменении импортов — `node backend/scripts/pwa-import-check.mjs`; для стилей — `node backend/scripts/design-lint.mjs`.
- Передай дизайнеру изменённые состояния, входные данные и путь воспроизведения по `docs/UI-ACCEPTANCE.md`. Назначенный прогон на стенде получает `access`.
- Изменения kit и разделов разделяет координатор при коммите; допускаемый перенос импортов описан в `.githooks/commit-msg`. Изменение API или общего поведения соседних клиентов — стык для архитектора.

История карты до сокращения: `git show 3929ea33:docs/roles/maps/frontend.md | rg -n 'слово|Cxxx'`. Подробные результаты остаются в отчётах задач.

- C272: трубы в штуках и пересчёт в исходную unit — `backend/pwa/sections/stock-worker-model.js:22,38,54`; подпись в метрах и очистка ячеек — `stock-worker-grid.js:16,44`; порядок металлов — `stock-worker-model.js:146,171`; приёмка native stock-only — `backend/pwa/core/route-access.js:47`, `backend/pwa/sections/stock-worker-scope.js:12`. [Отчёт](../../crew/C272-worker-pipe-pieces/REPORT-FRONTEND.md).
- C271: адресное раскрытие — `backend/pwa/sections/stock-worker-details.js:42,100`; пагинация и сброс кэша при обновлении — `stock-worker-context.js:66,127`; UUID до подтверждённого ответа — `:97`; форма заказа и поздний ответ — `stock-worker-context-view.js:65,115`; адресное обновление и внешние версии заявок — `backend/pwa/main.js:714,738`. [Отчёт](../../crew/C271-worker-stock-context/REPORT-FRONTEND.md).

- C237: различение договора и производственного заказа — `backend/pwa/sections/salesorders.js:50` (тип/заголовок), `:532` (крошка), `:708` (поиск); резервное имя PDF — `backend/pwa/sections/order-attachments-zip.js:94`. Подвал — `backend/pwa/sections/order-footer.js:64`. Регрессии — `backend/pwa/sections/c237-contract-labels.test.mjs:18`.
- C238: переход из ограниченной колонки к списку — `backend/pwa/ui/kit/board.js:276`; регрессия настоящего paint.onClick → viewStore — `backend/pwa/ui/kit/board-more.test.mjs:35`. Месяцы определяет раздел; board их не обещает и paid-периоды не создаёт.
- C240: stockScreenAccess/readonly-panel guard — `backend/pwa/core/route-access.js:67,87`; readonly cells после C242 — `backend/pwa/sections/stock-grid-input.js:17`, `stock-worktable.js:16`; настройки роли classic helper — `backend/admin/role-stock-views.js:3`. Матрица и доказательства — [FRONTEND-REPORT](../../crew/C240-director-stock-screens/FRONTEND-REPORT.md).
- C243: отсутствие предложения отдельно от истории закупок — `backend/pwa/sections/supplier-catalog.js:106,348`; подсказка карточки — `backend/pwa/sections/supplier-catalog-card.js:257`; регрессия DNS/цены — `backend/pwa/sections/c243-catalog-history.test.mjs:13`.
- C241: context/подтверждённая установка до upload — `backend/pwa/ilogic/passport-images.iLogicVb:511,597`; неизменный commit/retry и 409 — `:559,580`; проверки протокола — `backend/pwa/ilogic/passport-images.test.mjs:43`. Реальный Inventor не подменять compile-check; детали — [FRONTEND-REPORT](../../crew/C241-inventor-installation-choice/FRONTEND-REPORT.md).
- C236: модельная инструкция упражнения — `backend/pwa/sections/passports/book-exercise-edit.js:22` (sideForm/raw CAS), `book-exercise.js:11` (снимок/read-only), `book-blocks.js:176` (use), `book-editor.js:194` (SKU guard). Браузерные сценарии — `book-exercise.test.mjs:63`; [FRONTEND-REPORT](../../crew/C236-trainer-exercise-instructions/FRONTEND-REPORT.md).

- C242: полная raw-номенклатура/scope/cache — `backend/pwa/core/stock-list.js:31`; контекст колонок/defaultsort — `backend/pwa/sections/stock.js:92,166`; ID-таблицы — `stock-worktable.js:16`; W/H/D без backfill — `metal.js:129`; kit snapshot — `backend/pwa/ui/kit/list.js:273`, полный экспорт — `backend/pwa/ui/list-export.js:41`. Проверки/снимки — [FRONTEND-REPORT](../../crew/C242-stock-section-order/FRONTEND-REPORT.md), опорный коммит36bdd4dc.

- C242 P2: разрешение inlinecount только при countMode single — ackend/pwa/sections/stock-dimension-columns.js:9; pipe/sheet readonly — stock-worktable.js:34, wood — wood-grid.js:116; multiple/unknown не пишут общий остаток, notes отдельно на материале. Коммит: незакоммиченная дельта после36bdd4dc; карта обновлена.
- C266: вложенный список (заявки, долги) в высоте окна — `backend/pwa/ui/panels.css:194` (шапка `--topbar-bg`, скролл `.table-wrap:268`); счётчик/hints/сброс — `backend/pwa/ui/kit/list.js:76,123,240`; продукция — `sections/products.js:65`; блоки заказов — `matching-queue.js:49`, `salesorders-unassigned.js:156`. Коммит: нет. Карта обновлена.

- C284: «Импортированные счета» после «Отменено» в `backend/pwa/sections/design-board-view.js`. Фильтры и отдельное представление источников — `request-imports.js`, фиксированный выбор, сверка и подтверждение в правой панели `importaction` — `request-import-actions.js` (регистрация в main.js и core/route-access.js). Проверки трёх тем — `c284-import-board-browser.test.mjs`.
- C280: видимый вторичный вход в «Заявках» — `backend/pwa/sections/requests.js:297`; каталог и корзина — `backend/pwa/sections/request-cart.js:55`, пагинация — `:77`, Excel — `:122`, запись и переход в «Заказать» — `:190`. Коммит: незакоммиченная дельта, фиксирует координатор. Карта обновлена.
- C280, выбор металлопроката: `backend/pwa/sections/request-cart-catalog.js:22` задаёт фотографии семейств, `:46` распределяет материалы по карточкам; `backend/pwa/sections/request-cart.js:284` показывает виды внутри семейства. [Приёмка](../../crew/C280-request-cart/METAL-CATALOG.md). Коммит: текущая дельта координатора.
- C280 · боковые статусы доски заявок: подключение в `backend/pwa/sections/requests.js:379`, раскладка в `backend/pwa/sections/design-board-view.js:13`, прокрутка колонок на ограниченной высоте в `backend/pwa/ui/kit/design-board.css:116`. Коммит: фиксирует координатор после приёмки.
- C104 · Выбор печати и подписи в комплекте заказа: `backend/pwa/sections/order-passport-plan.js:75`, браузерная проверка четырёх вариантов `tools/design-checks/passport-order-print.test.mjs:52`. Коммит: фиксирует координатор после приёмки.
- C291: Excel поставщику из карточки — `backend/pwa/sections/invoice-workspace.js:60,305,372,385`; строки файла — `backend/pwa/sections/request-cart-output.js:28,45`; UI-тест — `backend/pwa/sections/c291-invoice-workspace-ui.test.mjs:106`. [Куда нажать](../../crew/C291-supply-workflow/UI-NOTES.md). Коммит: фиксирует координатор. Карта обновлена.

- C303: шапка, позиция с метаданными и секции корзины — `backend/pwa/sections/request-cart-layout.js:9,15,26`; подключение — `request-cart.js:233,282`; стили — `backend/pwa/ui/kit/kit.css:617`. Коммит: незакоммиченная стендовая дельта от `747b91b8`. [Проверка](../../crew/C303-catalog-cart-layout/UI-REVIEW.md).
- C303, надёжность отправки: атомарная фиксация и откат при квоте — `backend/pwa/sections/request-cart-drafts.js:25,55`; проверка сохранённой команды перед POST — `request-cart-section.js:58`; квота, старый формат и точный повтор — `c280-request-cart-browser.test.mjs:780,836,871`. Коммит: незакоммиченная стендовая дельта от `747b91b8`.
- C303, перевод сохранённой корзины: подтверждение и точный повтор — `backend/pwa/sections/request-baskets.js:94`, восстановление с доски — `:232`, поставщик для всех длин — `request-cart.js:50,351`, поле справочника — `request-cart-layout.js:38`, Chromium — `c280-request-cart-browser.test.mjs:951,1031`. Коммит: незакоммиченная стендовая дельта, фиксирует координатор. Карта обновлена.
- C303, поиск поставщика: поле с выбором по ID в `backend/pwa/sections/request-cart-layout.js:46`, верхний слой для списка внутри таблицы в `backend/pwa/ui/kit/pick.js:36`, сценарий 85 поставщиков в `c280-request-cart-browser.test.mjs:1100`. Коммит: незакоммиченная стендовая дельта, фиксирует координатор. Карта обновлена.
- C304, связанные заявки в корзине — `backend/pwa/sections/request-basket-lines.js:10,32`; отдельная команда и точные ID — `request-baskets.js:82,218`; E2E Chromium — `c280-request-cart-browser.test.mjs:1214,1254,1275`. Коммит: незакоммиченная стендовая дельта, фиксирует координатор. Карта обновлена.
- C304, связанный поставщик в редакторе — `backend/pwa/sections/request-cart-section.js:19`, подтверждение PATCH и просмотр — `request-basket-lines.js:37,50`, Chromium — `c280-request-cart-browser.test.mjs:1342`. Коммит: незакоммиченная стендовая дельта, фиксирует координатор. Карта обновлена.
- C305, метаданные корзины и сохранение состава — `backend/pwa/sections/request-basket-product.js:12,64,86`; карточка изделия и повтор закупки — `product-purchase-baskets.js:50,161`; Chromium — `c280-request-cart-browser.test.mjs:1581,1612`. Коммит: незакоммиченная стендовая дельта, фиксирует координатор. Карта обновлена.
- C307, общий корпус корзины — `backend/pwa/sections/request-baskets.js:27`; представление партии и возврат — `request-basket-order-card.js:39,72`; действия редактора — `request-cart-section.js:20`; Chromium — `c280-request-cart-browser.test.mjs:1724,1779,1822,1835`. Коммит: незакоммиченная стендовая дельта, фиксирует координатор. Карта обновлена.

- C309 · правка состава черновика: `backend/pwa/sections/request-invoice-actions.js:7` различает оформление и правку состава. `backend/pwa/sections/invoice-workspace.js:28` сохраняет режим после перечитывания. `backend/pwa/sections/invoice-workspace-api.js:30` передаёт версию только из этого входа. Опора f28c3078, коммит фиксирует координатор. [Проверка](../../crew/C309-draft-invoice-lines/UI-REVIEW.md).
- C335 · прямой перенос: [request-invoice-merge.js:171](../../../backend/pwa/sections/request-invoice-merge.js#L171), [состав корзины](../../../backend/pwa/sections/request-basket-lines.js), [поиск и выбор в счёте](../../../backend/pwa/sections/invoice-workspace-add.js#L60), [уведомление без захвата мыши](../../../backend/pwa/sections/request-basket-moves.js#L16). Коммит фиксирует координатор. [Проверка](../../crew/C335-merge-invoice-drafts/UI-REVIEW.md).

- C309 · счёт и исходная корзина: `backend/pwa/sections/request-basket-order-card.js:150` группирует внешний блок по ID счёта, `backend/pwa/sections/invoice-basket-view.js:59` открывает состав без записи, `backend/pwa/sections/invoice-workspace.js:345` выводит переход из шапки. Опора f28c3078, коммит фиксирует координатор. [Проверка](../../crew/C309-draft-invoice-lines/UI-REVIEW.md).

- C309 · Excel корзины: `backend/pwa/sections/request-cart-output.js:14` сопоставляет точный ID, `backend/pwa/sections/request-cart-excel.js:7` повторяет пакетную загрузку после ошибки, `backend/pwa/sections/request-cart-pipe-input.js:79` сохраняет точные варианты и прежние пакеты отправки. Опора b6ad53be, коммит фиксирует координатор. [Проверка](../../crew/C309-cart-export-article/REPORT-FRONTEND.md).

- C309 · фото и реквизиты строки закупки: `backend/pwa/sections/basket-line-details.js:18,38` — общие данные и раскрытие, `backend/pwa/sections/request-cart-catalog.js:47` — точная каталожная строка, `backend/pwa/core/photo-url.js:10` — запасной источник фото. Коммит фиксирует координатор. [Проверка](../../crew/C309-basket-line-details/UI-REVIEW.md).

C337 · [Приёмка](../../crew/C337-offer-project/UI-REVIEW.md). В backend/pwa/sections/offers вход project-entry.js, состояние project.js, редактирование project-form.js и project-line.js, расчёт project-model.js, части project-upload.js. Доступ через core/route-access.js и main.js.
