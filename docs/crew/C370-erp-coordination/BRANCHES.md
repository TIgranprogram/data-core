# ERP · Разбор Git на 25.12.2026

База после получения ссылок GitHub — `origin/main` на `b8c96046`. 23 удалённые ветки с несовпадающей историей и 56 локальных коммитов вне ссылок origin. Порядок сверки — merge-base для ветки, первый родитель для коммита, затем содержимое против текущего main. Сравнивались деревья, полные версии файлов, фрагменты добавленного текста и stable patch-id вершины с немержевыми коммитами основной линии с 18.11.2026. Сходство названий само по себе не считалось переносом.

А — основная функция уже в main. Б — отдельный полезный кандидат. В — историческая версия. Г — пересечение реализаций. Д — вопрос владельцу. Для каждой строки указано основное решение. Колонка «Файлы» показывает число точных совпадений конечной версии с main среди всех изменённых путей. «Патч» относится только к вершине. Прочерк не исключает перенос частями. Статическая сверка не подтверждает работоспособность. Ветки целиком не переносить. Ничего не удалять.

Из 23 веток 12 отнесены к А, 3 к Б, 5 к В и 3 к Г. Из 56 локальных коммитов 54 отнесены к А, один к Б и один к Г. Отдельных переносов категории Д нет. Решения по утверждению стандарта и удалению остаются у владельца.

## Ветки GitHub

| Источник | Решение | Файлы | Патч в main | Содержание и основание |
|---|---|---|---|---|
| `codex/archive-local-stash-2026-11-21 488d48fd` | В | 1/6 | — | Архив C170 и ночного прогона. Не возвращать ограничение testDb только на datacore-test-c170 из c170-passport-source.e2e-spec.ts |
| `codex/asus-ui-1222 49b5b2cf` | Г | 3/8 | — | Пульт и тест быстрых команд совпали. В main.js GROUP_OF, requests.js и screens.css сохранились отличия. ASUS сравнить ввод количества и отступы на телефоне на свежей базе |
| `codex/c173-evidence-1212 cf58f974` | Б | 2/9 | — | Паспорта C173. Выделить три теста c173-completeness.e2e-spec.ts отдельно от старых задач Пульта |
| `codex/c287-backup-1312 7ba8a94f` | В | 4/7 | — | Проверка резервов 13 декабря в REPORT.md C283 не доказывает текущую доставку |
| `codex/c287-docs-ready 2e381a74` | А | 4/6 | — | TZ-PILOT-INPUT.md C284 совпал. Старые статусы PLAN не возвращать |
| `codex/c287-max-receipts 316d96a6` | Г | 0/99 | — | Альтернативная транзакция max-invoice.service.ts create/apply обновляет requests и решения. Приоритет за C368/C369. Отдельно изучить тесты повторного импорта |
| `codex/c287-pdf-help-1212 a822cc05` | Б | 1/8 | — | production-orders.controller.ts pdf работает. Нет описания двоичного ответа в методе. Выделить декораторы Swagger и проверку схемы, пересобрать контракт |
| `codex/c287-qa-release-smoke-evidence a4aa244e` | В | 1/2 | — | Протокол qa-release-smoke-1212.md устарел для допуска. ТЗ осталось в main |
| `codex/c287-receive-reserve-deps 27151bb9` | А | 4/9 | — | Lockfile, guard приёмки и supply-receive-replay.ts совпали. Не заменять текущий SupplyService |
| `codex/c287-reserve-verified cec3eb1b` | А | 8/17 | 01fbbec8 | PDF и проверки ролей есть. Не заменять остальную дельту снабжения |
| `codex/c287-summary-1412 e267cbef` | В | 5/10 | — | Отчёт по резервам и зависимостям исторический. Не менять register-task.ps1 без согласования |
| `codex/c287-supply-card 42db3802` | В | 0/2 | — | Карточка module-supply.md предшествует текущим правилам импорта C368 и C369 |
| `codex/c309-basket-fold-stable c648f11a` | А | 4/7 | 85e3b1b6 | C309. Четыре снимка совпали, проверка стрелки пережила последующее изменение c280-request-cart-browser.test.mjs |
| `codex/c322-production-orders 921fd531` | А | 2/9 | ebe32c2f | C322. matching-queue.js unmatchedPlate и unmatchedTop уже в основной линии |
| `codex/c323-stock-filter-panel 2cbe9e4a` | А | 4/14 | — | C323. Панель в stock.js и stock-dimension-columns.js. Тест c323-stock-filter-panel-browser.test.mjs доработан |
| `codex/c332-watch-lock-wait 3e6ad560` | А | 4/5 | be62e5cf | C332. release-artifact.sh, standby-release.sh, ha-release-lock.sh, ha-standby.sh совпали |
| `codex/design-board-assign-release-20261207 3bcc9639` | А | 42/84 | 438c865e | C286. order-lines.js и salesorders-next.js. Брать только текущие переходы |
| `codex/design-board-scroll-release-20261207 867fbb7a` | А | 41/79 | 5bdd754f | Прокрутка design-board.css, то же дерево у 25c4e750 |
| `codex/product-classification-release-20261207 a04bb188` | А | 53/101 | 3da6f2ee | request-cart-drafts.js и request-cart.js. Не возвращать сопутствующие версии iLogic |
| `codex/request-rail-release-20261203 25c4e750` | А | 41/79 | 5bdd754f | Тот же итоговый снимок, что 867fbb7a, включая design-board.css |
| `codex/wip-20261211-supply-snapshot a6987c96` | Г | 13/52 | — | C309. request-bulk.js совпал. Сравнить request-catalog-position.js, request-cart.js и supplier-catalog.js с текущим подбором по полному артикулу |
| `codex/wip-c283-look-checkpoint 55c22d69` | Б | 12/31 | — | C284. tools/document-intake/extract-xlsx.py invoice_money отсутствует. Выделить тесты расчёта Excel отдельно от старой обвязки API |
| `integration/erp-1224 40d445bc` | А | 142/148 | — | Полное дерево равно 7c06e3b6. Все дальнейшие изменения MAX оставить |

## Локальные коммиты

| Источник | Решение | Файлы | Патч в main | Содержание и основание |
|---|---|---|---|---|
| `c4779a08` | А | 8/9 | — | a6b9acf1 и 460681bd. Тест C335 ширины и шесть снимков совпали |
| `1e2320ef` | А | 5/10 | — | a6b9acf1. invoice-attachment-form.js с округлением совпал целиком |
| `304ca83d` | А | 10/16 | — | a6b9acf1. request-board-actions.js совпал, действия на этапе «Формировать» через formationActions |
| `5214e438` | А | 0/3 | — | 732f450b. В mountBoard есть groupButton и iconActions. Перетаскивание позже менялось |
| `2d58ad08` | А | 5/7 | — | a6b9acf1. buildAttachmentForm и проверки C308. Округление дополнено |
| `12583d97` | А | 0/1 | — | 732f450b. Правила kit.css для полей строки на месте |
| `ad97edb7` | Г | 3/8 | — | a6b9acf1. В freeInvoiceRequestIds иной контракт. В main учитываются даже повреждённые квитанции. Не возвращать фильтрацию только активных |
| `30c66528` | А | 11/21 | — | a6b9acf1. formationActions и invoiceBasketAction, позднее уточнены действия |
| `1c1c977a` | А | 0/4 | — | 732f450b. mountBoard выводит головные элементы и компактные кнопки |
| `bcbf99d8` | А | 8/24 | — | DTO и supply-basket-order.writer.ts совпали. Сохранить дальнейшую редакцию supply-basket-links.service.ts |
| `e6d2a59b` | А | 9/9 | 12b1b642 | Все девять файлов совпали, включая transfer-uploads.cjs |
| `2798e13b` | А | 26/60 | 0353adcc | Перенос mergeDraftLines и SupplyInvoiceService. Доработан в C335 |
| `0243f2ea` | А | 1/4 | 8db27a9a | Перетаскивание и toast.js. Не заменять позднюю версию drag.js |
| `e9317de4` | А | 7/14 | 3478a1f3 | Фотографии basket-line-details.js и request-position-card.js |
| `ba8930c3` | А | 3/9 | 3aed48ce | Подтверждение обновления standby-release.sh. Далее изменено ожидание блокировки |
| `1ce529f5` | А | 1/1 | 5e3bd915 | confirm-token.spec.ts совпадает |
| `d1ca7096` | А | 27/32 | 8cb1dd5c | Фоновые процессы через ha-background-gate.ts |
| `42e785c2` | А | 1/5 | 651d0273 | Ожидание моста в release.sh. Тот же патч, что b1492e47 |
| `b1492e47` | А | 1/5 | 651d0273 | Ожидание моста в release.sh. Тот же патч, что 42e785c2 |
| `695635f9` | А | 16/22 | f8c71054 | Переходы main.js и admin.js |
| `35e9936c` | А | 2/6 | 21986308 | Локальные цели в switch-watch.sh и ha-bridge.sh |
| `f813016f` | А | 1/4 | e4c05bfc | Чтение product-passport.controller.ts и тест C170 |
| `972c5843` | А | 11/17 | — | offsite.ts и контроль ссылок purge-references.ts |
| `2c9dfdca` | А | 1/3 | 0332e38d | Путь SSH в ha-bridge.sh и switch-watch.sh |
| `c0621cd3` | А | 3/8 | — | switch.middleware.ts и control-switch.e2e-spec.ts совпали |
| `7aaab2b8` | А | 7/9 | — | C329. security-tracker.ts и security-dashboard.js совпали |
| `3dceb702` | А | 1/5 | — | C329. security.ts и тест c329-admin-security.e2e-spec.ts |
| `262559b1` | А | 11/15 | — | C328. dicts-ops.js, module-category-picker.js и приемочный тест совпали |
| `e04c727a` | А | 8/11 | b348baec | Политика dicts-merge-policy.ts |
| `9b48f44a` | А | 1/3 | fac4a536 | Отчёт C329, проверка доступа отдельно |
| `d7bbd1db` | А | 1/8 | — | C329. control-dashboard.js совпал, security-dashboard.js обновлён |
| `c2be6fe3` | А | 1/10 | 38f99fd3 | C329. security-tracker.ts с последующими изменениями |
| `62ce9601` | А | 3/4 | 304f6a71 | book-field-editor.js и тест book-autofill |
| `a9c6ae1f` | А | 3/6 | cca495bf | sameSectionTarget в book-section-dimensions.js |
| `06d773db` | А | 11/19 | a3217fa6 | sectionDimensionChange. Учитывать позднюю проверку sameSectionTarget |
| `9c461b55` | А | 2/6 | da4a5a66 | showcase-measurements.ts и проверка конфликтов |
| `c1babb31` | А | 0/1 | 287cc567 | Редакторы в kit.css |
| `4d4fcb72` | А | 1/1 | f4927d04 | UI-REVIEW.md совпадает. Это история прогона |
| `e7eb496b` | А | 6/14 | 28369736 | book-modules.js openBookModules и shortModuleBlocks |
| `c13320dc` | А | 0/1 | a0dc95db | Кнопки модулей в kit.css |
| `a4dc71d5` | А | 2/4 | 0e1429ea | Единицы в work-composition.js |
| `7346516c` | А | 2/8 | 14b57970 | Состав в work-composition.js, design-requests.js |
| `ba080667` | А | 7/17 | — | work-card.js, list-filter-state.js и тесты C322 совпали |
| `7f777562` | А | 2/4 | 8a52a557 | Фокус в card.js и pop-menu.js |
| `27843ba8` | А | 1/2 | — | TZ-PILOT-INPUT.md C284 совпал. Не возвращать более ранние строки PLAN |
| `81e8316b` | А | 2/4 | 01fbbec8 | production-orders.controller.ts pdf. Эквивалент вершине cec3eb1b |
| `b6490852` | А | 2/6 | 9e094bed | Защита supply-draft-basket-replay.guard.ts |
| `38c513f1` | А | 1/2 | — | Как 27843ba8, TZ-PILOT-INPUT.md совпал |
| `d2b7686f` | А | 2/3 | f66da30a | server.mjs Пульта и job-streams.test.mjs |
| `cd7cdce6` | А | 5/13 | — | Оба теста Excel и перехода совпали, как и три XLSX |
| `a0f7e448` | А | 0/9 | fb977415 | Вход через invoiceBasketAction, позже пересмотрен 2e3c8843 |
| `ea7aaed7` | А | 4/5 | 630df5d6 | Команды в kit.css. Сохранить последующие правила |
| `9501c228` | А | 11/17 | — | C309. catalogOrder отдельно от catalogQuery в supplier-catalog-filters.js |
| `5e8c1c7b` | А | 0/1 | 457e07b1 | Сброс в list-rows.js |
| `5e822865` | А | 10/27 | — | 5c8b65f9. Смена поставщика в invoice-workspace-forms.js и SupplyInvoiceService. Учитывать более позднюю проверку версии ca5502dd |
| `3f531aac` | Б | 0/2 | — | vk0003-preview.e2e-spec.ts. Отдельная тестовая БД, три PNG, проверка образца без выдачи номера |

## Проверки до переноса

- C284 и C287. Офису сравнить invoice_money с текущим workbook, на синтетической книге проверить скидку, НДС внутри и сверху, скрытые столбцы и расходящийся итог. Расхождение требует разбора. Из 316d96a6 брать только идеи проверок. Один исходник MAX при повторе даёт одну строку импорта, без подтверждения нет заказа, движения или оплаты.
- C287. Для описания PDF проверить реальный application/pdf и отсутствие цен, отказ без допуска и совпадение схемы. Сохранить действующий canSeeMoney. Материалы старых прогонов не считать новой приёмкой.
- C309. Проверить подбор двух похожих артикулов с ведущими нулями, раздельную сортировку цен и фильтрацию, узкую колонку и возврат из счёта в нужную корзину. C335 проверить повреждённую квитанцию удалённой корзины, исключить повторную привязку.
- C332. На изолированном стенде воспроизвести краткое занятие замка и длительное занятие с отказом. Наличие патча не доказывает обновление Home.
- Паспорта. После сверки с действующим стандартом ПС и старыми проверками C173 испытать потерянный ответ без второго номера, отдельную зону DIO, различие состава полного и краткого варианта и образец VK-0003 без выпуска. Исторические результаты и вложения не подменяют проверку. Утверждение ПС остаётся у владельца.
- ASUS. До изменений сравнить две версии адаптивного интерфейса с актуальным main на одинаковых размерах окна. Сохранить оба варианта, передавать на рассмотрение только недостающие различия. Владелец решает о смене регламента и любых удалениях отдельно.
