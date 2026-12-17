# Карта роли architect

## Сверка 17.12.2026 · a300509b

На a300509b проверены 4 коммита с 186492d4. `audit-cycles.js` дал 0 взаимных пар, 10 известных длинных циклов, новых нет. В C341 проверена связь снимка с исходной строкой. На прототипе без наблюдателя обнаружена массовая загрузка.

**Контрольное задание.** Для списка из 200 строк с одним пропуском потребуй от frontend проверку задержанных ответов. До четырёх одновременных чтений, остановка очереди при закрытии, разные фото двух № 9. Сверь изменения областей видимости и выдачи отдельно от рендера.

Проверь дельту от этой версии. [Порядок передачи](../README.md#как-дать-задание-и-обновить-память-роли) · [границы обхода](../../crew/C338-agent-coverage/ROUND.md).

## Опорные материалы и прошлые проверки


коммит: e5bc75d2 (база проверки C330). `release-artifact.sh:6` — полный SSH-приём и контроль хэша до исполнения. `standby-release.sh:110` — квитанция после состояния собственного замка. `switch-watch.sh:369` — независимая сверка до завершения refresh и повышения. [Рецензия](../../crew/C330-office-primary/PIPELINE-ARCH.md).

коммит: 02bccfcf (база серверной дельты C309). `supply-invoice.service.ts:840` — атомарная правка черновика и защита суммы. `supply-basket-links.service.ts:189` — подтверждённая операция и актуальный состав без смены исходной квитанции. 28 HTTP-тестов, 0 новых циклов. [Архитектурная приёмка](../../crew/C309-supply-journey/ARCH-ORDERED-EDITOR.md).

коммит: 030620a8 (база проверки уточнения C309). `purchase-line-details.ts:15` и `supply.service.ts:288` — без подстановки фото и цвета другого артикула. HTTP 12/12. [Отчёт](../../crew/C309-basket-line-details/ARCH-REVIEW.md).

коммит: 9be56d07 (база серверной проверки фото и артикулов C309). `purchase-line-details.ts:19` — пакетное чтение по точной идентичности. `supply-basket.service.ts:153` — обогащение после проверки доступа. [Отчёт](../../crew/C309-basket-line-details/ARCH-REVIEW.md).

коммит: 4af6ae9c (база выпуска C303–C309, 10.12.2026). `supply-basket.service.ts:443` — транзакционный возврат с защитой повтора. `supply-invoice.service.ts:698` — ревизия и повтор привязки. `invoice-amounts.ts:67` — видимая доля доставки. [Сверка выпуска](../../crew/C309-requests-screen-audit/RELEASE-ARCH.md).

коммит: 0c01ee3b (база проверки рабочей дельты C104, 03.12.2026). `passport-attached-marks.ts:83` — фильтрация готового PDF ограничивает бюджет растров и проверяет все ресурсы до замены в копии. `passport-pdf.service.ts:286` возвращает ошибку с номером проблемного паспорта. Проверка готового пакета и неоднозначных ресурсов — 7/7, новых циклов 0.

коммит: 2fd215fb (база проверки рабочей дельты C284, 03.12.2026). `supply-invoice.service.ts:393` — выставление принятого черновика сверяет стоимость строк и версию счёта в транзакции. При совпадении меняются статус и версия, фиксируется история цен. `supply-invoice.service.spec.ts:502` — повтор, конфликт версии, смешанная правка и валютная оценка. Новых циклов 0, нарушений закрытых границ 0.

коммит: 122797c5 (база staged-проверки C284). `supply.controller.ts:418` — право на суммы до повтора; `supply.service.ts:619` — проверка складской области; `supply-document-line.ts:48` — сверка полей при повторе. `supply-invoices.e2e-spec.ts:31` проверяет конкурентный повтор и неизменность числа материалов, остатков, движений и оплат. Новых циклов 0.

коммит: df32c449 (база проверки рабочей дельты C141, 30.11.2026). [Общая печать и ZIP](../../crew/C141-passport-book-etalon/ARCH-ORDER-PRINT.md). `passport-pdf.service.ts:161` — квота ZIP до накопления файлов, 413 без отметок выдачи. `passport-order-pages.ts:23` — перенос страниц выбранных исходников. Два набора Jest, 11/11.

коммит: 0b71e5bf (HEAD при итоговой проверке рабочего дерева C182, 30.11.2026). [Имена экземпляров, спортивный профиль, геометрия](../../crew/C182-passport-data-source-choice/ARCH-REVIEW.md). `passport-queue.spec.ts:53` — неоднозначный черновик скрывает имя и ссылку. `product-passport.service.ts:656` — проверка версии карточки. `passport-game-equipment.ts:74` — старое составное изделие сохраняет собственные ограничения, итог 12/12. `passport-images.iLogicVb:1352` — проверка полной глубины ямы; на чертеже 1102 стойка входит на 50 мм в щебень, под ней ещё 50 мм. `tools/night.mjs:251` — отдельный stdout очереди, три адресных теста прошли.

Проверка C280, dc3325a7, 28.11.2026. `supply/request-cart-create.guard.ts` проверяет право на пакетную запись до обработки повтора. `backend/pwa/main.js:452` проверяет оболочку, поколение и маршрут перед обработкой результата импорта. Поздний отказ при переходе из корзины в счета подтверждён в Chromium, 1/1 (`c280-request-cart-browser.test.mjs:410`).

Предыдущая проверка C280 (база 4bd23dd1): `stock.controller.ts:105` — доступ к закупкам через раздел заявок; `supply.service.ts:1047` — остаток после частичной приёмки. История в `catalog-purchases.ts:17` читается без ограничения по дате, скорость на длинной истории не измерена.

Открой ТЗ, эту карту и свою часть вывода `node backend/scripts/review-scope.mjs owners --plan <пути>`. Перед коммитом используй `--staged`.
Границы и проверяющие заданы в [реестре](../ownership.json). Читай назначенный diff и только нужные функции или разделы по ссылкам ниже.

**Ответственность.** Границы участков, публичные контракты, общие коллекции с CRM, сохранность данных, скорость и постоянные ворота. Архитектор проверяет и принимает решения по стыку. Код исправляет назначенный владелец.

- Найди затронутые модули и их потребителей в `docs/MAP.md`, затем открой соответствующий раздел `docs/ARCHITECTURE.md`. Для паспортов сверь ПС-ID в `docs/PASSPORTS-STANDARD.md`.
- Для пересечения зафиксируй основного владельца, обязанности каждой стороны и проверяемый контракт. Новую границу или обязательную проверку одобряй по конкретной дельте с причиной, положительным и отрицательным примером, стоимостью прогона.
- Владелец участка может исправить воспроизводимый дефект, добавить регрессию или замер роста и скорости. Для изменения общей политики или добавления постоянного блокирующего шага он передаёт архитектору diff и результаты.
- Зависимости модулей: `node backend/scripts/audit-cycles.js`. Публичный API: сравни затронутый маршрут, его DTO и потребителя. Для изменения транзакции или конкурентного обновления запроси адресный тест на гонку.
- Миграции: сохранность исторического чтения и область изменения новых записей. Пример адресного аудита архитектуры — [C180](../../crew/C180-passport-architecture-audit/AUDIT.md). Границы изолированной проверки выпуска — [C166](../../crew/C166-server-schedules/ARCH-HOST-REVIEW.md).
- В выводе укажи принятые пути и контракт, проверенную дельту, выполненные проверки и остаток. Для исправленного дефекта перечитай затронутый участок и необходимый стык.

История карты до сокращения: `git show 3929ea33:docs/roles/maps/architect.md | rg -n 'слово|Cxxx'`. Подробные результаты остаются в отчётах задач.

- C242: [точечное ревью склада/kit, P2 закрыт](../../crew/C242-stock-section-order/ARCH-REVIEW.md), [контракты](../../crew/C242-stock-section-order/ARCH-PLAN.md). Aggregate quantity не является baseline одной storageitem; countMode failclosed + transaction multiple409 проверены18адресными тестами.
- C241: [повтор legacy-create/both-absent](../../crew/C241-inventor-installation-choice/ARCH-REVIEW-BACKEND.md): private create bypass не публичен; отсутствие raw ID проверяется также против вычисленного installation leaf.
- C242: [outer transaction/session repeat](../../crew/C242-stock-section-order/ARCH-TX-REVIEW.md): preflight в той жеsession, outer write возвращаетvoid безprecommitresponse; публичная проекция послеcommit сохранена.
- C242 QA TX2: [локальная граница PATCH шага/barsOf](../../crew/C242-stock-section-order/QA-TX2-ARCH.md); shared transaction wrapper не меняется, txworktypes обходят globalcache.
- C244: [photo projection план](../../crew/C244-order-product-photo/ARCH-PLAN.md): income originals выше каталога/overview; shared resolver вниз вcommon, batch/no persist, прежнийphotoresponse.
- C244: [frozen backend review PASS](../../crew/C244-order-product-photo/ARCH-REVIEW.md):6SHA/16unit, productionlistcovernull и frozenarchive не менялись.
- C245: [security-plan Pultremember](../../crew/C245-pult-remember-login/ARCH-PLAN.md):exacttrustedprod+прежнийloopback, CurrentUserDPAPI onlyrefresh, singleaccount/siteerase, rotation/transient/AUTH раздельны.
- C245: [runtime review](../../crew/C245-pult-remember-login/ARCH-REVIEW.md):rotationfailure не подтверждаетстарыйdiskblob, текущийrefresh остаётсявmemory; тестовыйfreezeотдельно.
- C245 final: offline-logout guard и boundedGemma4probe review PASS,3runtimeSHA вARCH-REVIEW; QA137Node/8authUI, широкаяDOMwaitгонка исправляется толькоtest.
### Исторические сведения до C260

- C246: [заменяемость доменов 2/5](../../crew/C246-architecture-modularity/REPORT.md). На момент C246 была 1 пара order-line-plan↔work (task-bars.ts:45). products: 28 записей вне product. АБЗ-3 открыт.
- C257: черновик [CONTRACT](../../crew/C257-shared-compat-contract/CONTRACT.md) шести shared. Замок S/G только с синхроном CRM; добавка A без копии в kppdf. `orderId` движений и брони — строка, у заявки — ObjectId. CRM→API не начат. Дерево kppdf не сверялось.
- C254-doc: data-core пишет шесть shared через хозяев stock/supply; find/count вне них — `common/shared-collections`. CRM kppdf пишет напрямую. CRM→API не начат. [C254 REPORT](../../crew/C254-shared-collections-layer/REPORT.md).
- C259: [план срезов](../../crew/C259-crm-api-client-plan/PLAN-SLICES.md). Цель — снять прямую запись kppdf, не паритет схем. Diff не нужен. C260+ только после приёмки плана и L-259. Пока процесс на VM — беречь общую Mongo. Код не начат.
