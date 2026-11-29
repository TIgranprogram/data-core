---
hash: 229b33764e89
id: module-supply
kind: module
sources: [backend/src/modules/supply/supply.controller.ts, backend/src/modules/supply/supply.service.ts, backend/src/modules/supply/supply-stock-request.controller.ts, backend/src/modules/supply/supplier-contract.controller.ts, backend/src/modules/supply/supply-invoice.service.ts, backend/src/modules/supply/supplier-catalog.service.ts, backend/src/modules/supply/request-cart-create.guard.ts, backend/src/common/roles-hierarchy.ts, backend/src/modules/stock/stock.controller.ts, backend/src/modules/supply/supply-invoice-payment.schema.ts, backend/src/modules/finance/finance.service.ts, backend/pwa/sections/request-cart.js]
checked: 2026-11-29
---
# Снабжение

> Черновик — локальный ИИ (наряд 003, факты `tools/starozhil/module-facts.mjs`), принял Claude 2026-11-13.

**Зачем:** вести закупку от заявки и счёта поставщика до оплаты и приёмки на склад, на заказ или по направлению затрат. Здесь же договоры и каталог поставщиков.

**Где** (маршруты — `supply.controller.ts`, `supply-stock-request.controller.ts`):
- Заявки: `/api/supply/requests` — список, создание, правка, корзина и восстановление, фото, `:id/receive` (приёмка), `:id/rollback-receipt` (отмена приёмки). Схема коллекции `supplyrequests` сохраняет совместимость с данными прежней CRM kppdf. [Состояние интеграции](../../docs/crew/C283-project-reliability/ARCHITECTURE.md).
- Витрина закупки читает доступные материалы из `GET /api/stock/lookup?catalog=1`. Из корзины можно скачать Excel или создать заявки в статусе «Заказать» через `POST /api/supply/requests/bulk`. [Код витрины](../../backend/pwa/sections/request-cart.js).
- Счета: `/api/supply/invoices` — реквизиты, строки заявок, объединение, приёмка, отдельные `:id/payments` и подтверждение `:id/undated-payment`. Коллекции `supplyinvoices` и `supplyinvoicepayments`.
- Рабочий склад: открытые заявки читаются из `GET /api/stock/items/:id/requests`, заявка на материал создаётся через `POST /api/stock/items/:id/request`. Контроллер снабжения проверяет область склада.
- Договоры: `/api/supply/contracts` — CRUD (`supplier-contract.controller.ts`). Коллекция `suppliercontracts`.
- Каталог поставщика: `/api/supply/catalog/items`, `counts`, `template`, `export`, `import` (Excel), `bulk`, фото. Коллекция `supplieritems`.
- Экран — `backend/pwa/sections/requests.js` и связанные.

**Правила:**
- Создание заявок из каталога проверяет доступ к «Заявкам», складскую область и право роли `requestCartCreate`. При наследовании действует настройка базовой роли или стандартное право менеджера и старше. На материал создаётся одна заявка с количеством и необязательным примечанием. Повтор того же пакета с прежним ключом возвращает те же заявки. [Контроллер](../../backend/src/modules/supply/supply.controller.ts#L398) · [Обработка пачки](../../backend/src/modules/supply/supply.service.ts#L675).
- Менеджер и администратор могут вернуть в истории отдельное поле заявки «Примечание» или «Доставка». Сервер сверяет ожидаемое значение, меняет только это поле и пишет событие. В корзину заявку переносит администратор, вернуть её может и менеджер с подтверждением пароля.
- `requestDate` — дата заявки, `neededBy` — срок поставки заявки в «Сегодня → Поставки». В счёте `date` хранит дату документа, `deliveryDate` и `note` меняются в блоке «Доставка». У платежа собственная фактическая дата. [Заявка](../../backend/src/modules/supply/supply.service.ts#L505) · [Счёт](../../backend/src/modules/supply/supply-invoice.service.ts#L395) · [Платёж](../../backend/src/modules/supply/supply-invoice-payment.schema.ts#L5).
- Просмотр истории оплаты требует права «Деньги». При записи платежа нужен доступ ко всем строкам счёта, сторно делает администратор. Рублёвая полная оплата, подтверждённая без даты, ждёт уточнения даты. [Оплаты](../../backend/src/modules/supply/supply.controller.ts#L154).
- Финансовая база счёта фиксируется после первого платежа новой истории, подтверждения полной оплаты без даты или начала приёмки. Добавление строк и объединение используют ту же проверку `lockReason` в `supply-invoice.service.ts`. Оплаченные и отменённые счета не объединяются.
- Если при объединении найдены дубли, вариант «Добавить без дублей» требует прав администратора. Для него дублирующиеся заявки отправляются в корзину.
- При приёмке заявки без связанного материала `SupplyService.receive` использует `StockService.receiveWithItem`. Сервер сопоставляет нормализованное название с действующими карточками и проверяет единицу. При нескольких совпадениях или разных единицах приёмка возвращает 409. Кладовщик выбирает либо явно подтверждает создание позиции. Создание или привязка материала, движение и отметка приёмки сохраняются одной транзакцией. [Проверенные случаи](../../docs/crew/C283-project-reliability/RECEIPT.md).
- При складской приёмке партиями `qty` открытой строки показывает остаток. Итоговое `receivedQty` закрытой строки сохраняет сумму партий. Применение одного ключа повтора не увеличивает принятую сумму.
- История правки суммы или количества принятой заявки показывает значения до изменения и после него. Для принятой строки счёта актуальное значение берётся при записи. Денежные поля истории доступны с правом «Деньги».
- Позиция каталога уникальна по паре «артикул + цвет» у поставщика — `supplier-catalog.service.ts:420`.
- Импорт каталога — только `.xlsx` с обязательными колонками и лимитом строк — `supplier-catalog.service.ts:434`.

**Связи:** [[module-fill-audit]] показывает пробелы в заявках и счетах. Приход на склад пишет движения в `stockmovements`. Для кассового отчёта по счетам с новой историей «Деньги» берут активные платежи по фактической дате и компании-плательщику (`payerCompanyId`). Суммы расхода по заказам идут из распределения платежа по заявкам. [Финансовая сводка](../../backend/src/modules/finance/finance.service.ts#L176).

**Ловушки:**
- Формат общих данных описан в `docs/crew/C257-shared-compat-contract/CONTRACT.md`. Карточка заявки и приёмка используют разные флаги записи C262 и C265.
