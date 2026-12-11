# C309 · Серверная приёмка материала, заявок и предложений

- **PASS.** Канонический ID — действующий `materials._id`. Категория остаётся в штатном DTO склада.
- [Чтение источников](../../../backend/src/modules/supply/supply.service.ts#L630) возвращает пагинированные `requestId, num, productUrl, supplierId, supplierName`. Только точная связь ObjectId или историческая строковая связь, без архива и финансовых полей. Допуск `requests` или `stock` плюс складская область. Роль только с прайсами и чужая зона получают 403. Исторический поставщик берётся из строки.
- [Предложения](../../../backend/src/modules/supply/supplier-catalog.service.ts#L474) хранят свой URL. Строгий POST проверяет материал и поставщика. Параллельное создание даёт 201/409, существующая связь остаётся. Старый POST сохраняет upsert. PATCH согласует `article/vendorArticle`, меняет цену, дату и URL только выбранной строки.
- [Валидация URL](../../../backend/src/modules/supply/product-url.ts#L4) допускает новые абсолютные HTTP(S). Хранение старого значения и заметки проверено. Штатный счёт читает ссылку связанной заявки. Специализированная C284 строка и её отпечаток сохранены.
- [Explain](../../../backend/test/e2e/canonical-material.e2e-spec.ts#L81) на MongoDB 4.4.30 при 600 посторонних строках использует действующий `materialId_1`, читает менее 12 документов. Индекс уже в схеме, штатный ensure-indexes его применяет. Дополнительный индекс не нужен.
- [HTTP](../../../backend/test/e2e/canonical-material.e2e-spec.ts) 4/4 на отдельной `datacore-test-c309-canonical-material` (:27409), штатные HTTP 29/29, unit 44/44, TypeScript и ESLint зелёные.
- Логи `tools/logs/c309-canonical-material-{regression,http-final,unit,types-final,lint-final}.log`. OpenAPI и карта API обновляются при интеграции.
