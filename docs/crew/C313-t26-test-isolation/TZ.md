# C313 — согласованная изоляция фикстуры T26

Сильный совет: gpt-6.2-astra; реализация: gpt-6.2-sol, low. Исходный факт: на чистом 0b1402f6 один Unicode-кейс увидел прежнюю запись другого кейса; остальные 129 наборов прошли. Первопричина не доказана.

Менять только beforeEach теста: всем существующим deleteMany, включая counters, явно задать writeConcern majority. После очистки оба соединения читают materials и names на primary с readConcern majority и требуют пустоту. При остатке сообщать namespace и _id. Сохранить артикул A, равенство ID, оба countassertions, исходный порядок и все барьеры. Production-код каталога, таймауты и retries не менять.

Приёмка: пять полных T26 на пяти новых одноразовых БД MongoDB 4.4, каждый 16/16 с первой попытки. Повторный сбой пустоты требует разбора подключения/очистки. Повтор конфликта после пустоты требует остановки выпуска и разбора snapshot в saveItem. Пять PASS подтверждают границу фикстуры, но не доказывают причину первого сбоя. Затем полный E2E чистого кандидата через прежний release-gate.

Справочная семантика, а не доказательство причины: [MongoDB Transactions](https://www.mongodb.com/docs/manual/core/transactions/), [Read/Write Concerns](https://www.mongodb.com/docs/manual/core/causal-consistency-read-write-concerns/).
