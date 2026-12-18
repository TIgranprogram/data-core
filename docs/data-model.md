#**C310 · Связи проектирования.** `productrequests.resolvedIncomeIds` хранит строки, которые действительно разрешены при закрытии новой заявки; у прежних записей без поля сохранён исторический способ чтения. Отдельная техническая коллекция `product_request_title_reservations` имеет `_id` из нормализованного названия и числовую `revision`: транзакционная запись сериализует создание и присоединение к открытой заявке. Это не справочник и не миграция старых заявок. Задачи сохраняют исходные `orderId`/`incomeId`; перенос позиции не перепривязывает историю и выпущенный снимок. [Контракт и проверки](crew/C310-design-audit/REPORT.md).

 Data Model — data-core (подмножество kppdf-8.0)

> Описание доменной модели **действующего** backend data-core.
> Исходная модель kppdf-8.0 (ERP, ~90 сущностей, 11 доменов) — в git-истории.
> В рамках задачи H (чистка CRM-модулей, ROADMAP P1.5) граница сужена до
> платформенного ядра + канонических справочников (VISION #4). Удалённые
> транзакционные домены (Sales, Warehouse, Procurement, Documents,
> Production-ордера, Finance-акты и т.п.) из этого документа убраны.

## Проверка счетов из Пульта

`supplyintakereviews` хранит служебный UUID черновика, владельца, область доступа, текущую серверную версию, SHA-256 и размер оригинала, хеш доказательств, проверенные реквизиты и результаты повторяемых запросов. Состояния — `validated`, `committing`, `committed`, `question`. Временный билет хранится как хеш с временем истечения. Ссылка на PDF становится доступна после фиксации карточки в Mongo. Байты хранятся в закрытом каталоге тома загрузок. [Маршруты C171](MAP.md).

## Сохранённые корзины снабжения

`supplybaskets.orderReceipts` хранит хеш команды, складские позиции заказа и квитанцию с UUID, итоговой ревизией, числом оставшихся строк, ID заявок и счетов. Квитанция сохраняется при последующих правках, закрытии и удалении остатка. Маршруты и права описаны в [карте снабжения](MAP.md).

`supplybaskets.orderDraftChanges[]` уточняет видимый состав конкретной операции заказа после правки черновика: `operationId`, `added[{requestId,materialId}]` и `removedRequestIds[]` исходных заявок. Снятая добавленная заявка исключается из `added`. Дельта сохраняется в одной транзакции со счётом и используется при чтении карточки и доски. Квитанция повтора `orderReceipts.result` сохраняет первоначальный набор. Операция с поправкой состава целиком не возвращается в черновик корзины.

`supplybasketlinks` содержит только исходный ID заявки в `_id` и ID корзины в `basketId`. Состав виден через API корзин. Признак `cuttingLocked` обозначает, что количество связано с записью о раскрое и правится в исходной заявке. Связь активна у действующей заявки «Формировать» без счёта, оплаты и приёмки. Квитанции корзины хранят отпечатки переносов и ID заказанных исходных заявок для правомерного повтора.

`supplybaskettemplates` (C305) хранит неизменяемый снимок закупки с `productId`, названием, базовым количеством, строками номенклатуры, автором и происхождением из ревизии `supplybaskets`. Старые цены, факты оплат/приёмки и ID исходных заявок в строки не копируются. Рабочие корзины могут хранить название и изделие. Закупка по шаблону хранит в `supplybaskets` ссылку на его ревизию, количество изделий, контекст позиции заказа, хеш команды и квитанцию.

`supplybaskets.returnReceipts` (C307) хранит UUID исходной закупки, возвращённые ID заявок, дату и автора. Данные записываются вместе с восстановлением связей `supplybasketlinks` и снятием исходных автоматических черновиков. Упорядочивание карточек использует прежние квитанции, отдельная коллекция не добавлена.

## Архив договоров и паспортов

В `salesorders` поле `activeArchiveVersion` указывает на активный архив, `archiveStateVersion` меняется при фиксации и возобновлении. Архивный статус группы вычисляется по действующим договорам. Старый этап `closed` сам по себе версию архива не создаёт.

`salesorderarchives` хранит неизменяемый манифест версии, снимки договора, строк, платежей, отгрузок, связанных записей и ссылки на файлы с SHA-256. `salesorderarchivechunks` содержит байты файлов, `salesorderarchivereopens` — отдельные квитанции возобновления с причиной и автором. Эти коллекции доступны через [маршруты C188](MAP.md).

## Коллекции, которых нет в этом документе

Истина — `*.schema.ts` и `GET /api/meta/schema`. Ниже имена коллекций со схемой в `backend/src`, которых нет в разделах этого файла (сверка C069 / C068-12; в отчёте C068 было «41», сейчас **43**):

`attributedefinitions`, `auditlogs`, `browserdevicegrants`, `color_references`, `counterparties`, `counterpartyroles`, `counters`, `designnotes`, `desktop_pairing_keys`, `deviceinvites`, `devlog_commits`, `devlog_docs`, `devlog_items`, `devlog_kit`, `devlog_releases`, `devlog_sessions`, `dictionary_labels`, `entityattributevalues`, `entitystatuses`, `expenses`, `featureflags`, `handoffs`, `idempotency_records`, `materialrequests`, `messagereads`, `messages`, `notifications`, `organizationcontacts`, `orgroles`, `productaliases`, `productattachments`, `productmodulephotos`, `productphotos`, `qrcodes`, `rate_limit_entries`, `sites`, `statusworkflows`, `stockmovements`, `storageitems`, `supplieritems`, `units`, `users`, `zoneassignments`.

## Обзор

Data-core — платформенное ядро (`auth`, `user`, `role`, `permissions`, `audit`, `setting`, `feature-flag`, `rate-limit`, устройства/desktop, `status`) плюс канонические справочники (организации, контрагенты, люди, площадки, категории, единицы, валюты, цвета, материалы, изделия, модули изделий, фото, EAV-атрибуты, виды работ). Описано **~28 сущностей**, сгруппированных в **7 доменов**, с явным указанием типов полей, FK-связей и обнаруженных аномалий. Актуальный состав модулей — `ROADMAP.md` (P1.5) и `backend/src/app.module.ts` (около 60 модулей

**Конвенции (применены ко всем таблицам ниже):**

- `id` → `ObjectId` (PK)
- `*Id` → `ObjectId` (FK)
- `*Ids` → `ObjectId[]` (multi-FK)
- `createdAt` / `updatedAt` / `deletedAt` / `*At` → `Date`
- `is*` → `boolean`
- Прочие типы указаны вручную (по контексту)
- ⚠️ = потенциальная проблема (см. секцию «Дубликаты и аномалии»)

## Политики

### Рублёвый учёт и исходная валюта счёта

Поле `priceCurrency` в `Material` (и любых других сущностях) **удалено**. Цены — в российском рубле (₽, ISO-4217: RUB); символ `₽` подставляется на уровне UI при форматировании. C158: исходная валюта документа поставщика хранится отдельно в supplyinvoices и исходных строках; RUB/USD/EUR/CNY/UE, курс/основание/подтверждённая рублёвая оценка. Публичные amount/priceHint и фактические платежи остаются рублями; неизвестный эквивалент не становится нулевым расходом. priceCurrency в Material не возвращается. Справочник валют (`Currency`, `/api/currencies`, seed `CurrenciesSeed`) присутствует как канонический справочник.

## Карта по доменам

| #  | Домен                       | Кол-во | Ключевые сущности                              |
|----|------------------------------|--------|------------------------------------------------|
| 1  | Identity & Access            | 7      | `User`, `Role`/`Roles`, `Permissions`, `FeatureFlag`, `RateLimitEntry` |
| 2  | People & Contacts            | 4      | `Person`, `Counterparty`, `CounterpartyRole`, `OrganizationContact` |
| 3  | Organizations                | 3      | `Organization`, `OrgRole`, `Category`          |
| 4  | Products & Materials         | 10     | `Material`, `Product`, `ProductModule`, `ProductPassport`, `Photos`, `AttributeDefinition`, `EntityAttributeValue` |
| 5  | Production                   | 1      | `WorkType`                                     |
| 6  | Finance                      | 1      | `Setting`                                      |
| 7  | System & Activity            | 2      | `StatusWorkflow`, `EntityStatus`               |
| **Total** |                          | **28** |                                                |

---

## 1. Identity & Access (Идентификация и доступ)

Системные сущности для авторизации, ролей и контроля доступа.

### `Counter` (Счётчик нумерации)

**Атомарный счётчик для генерации номеров документов (КП, договоров, заказов).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `entity` | `string` | Имя сущности (`Product`, `Material`...) |
| `prefix` | `string` | Префикс номера |
| `year` | `number` | Год (для ежегодного сброса) |
| `seq` | `number` | Текущий sequence |
| `name` | `string` | Опциональное имя счётчика |
| `value` | `number` | Альтернативное значение |
| `referenceGuard` | `number?` | В служебном счётчике C162 сериализует новые ссылки и изменения дерева статей; не меняет `seq`/ревизию дерева при платеже |

### `User` (Пользователь)

**Системный пользователь платформы.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `username` | `string` | Логин |
| `email` | `string` | — |
| `displayName` | `string` | — |
| `passwordHash` | `string` | bcrypt/argon2 |
| `password` | `string` | ⚠️ дубликат `passwordHash` — кандидат на удаление |
| `role` | `string \| string[]` | Роль (одна или несколько) |
| `isActive` | `boolean` | — |
| `lastLoginAt` | `Date` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |
| `deletedAt` | `Date?` | soft delete |
| `permissions` | `string[]` | Явные разрешения |
| `phone` | `string` | — |
| `refreshTokenVersion` | `number` | Инвалидация refresh-токенов |
| `fullName` | `string` | — |

### `Role` (Роль)

**Системная роль с набором прав.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `name` | `string` | Системное имя (slug) |
| `label` | `string` | Отображаемое название |
| `description` | `string` | — |
| `permissions` | `string[]` | Список permissions |
| `isSystem` | `boolean` | Системная (нельзя удалить) |
| `sortOrder` | `number` | — |
| `sectionIds` | `string[]` | Связь с секциями UI |
| `appSections` | `string[]?` | SK-8a: разделы «Рабочего места», видимые роли (ид из `common/app-sections.ts`); нет / пусто — по иерархии роли; только видимость, не права |
| `stockViews` | `('pipe'\|'sheet')[]?` | C240: дополнительные экраны склада для чтения в интерфейсе. Нет поля — директор наследует оба, остальные без дополнительных экранов; `[]` явно отключает. Не меняет appSections, API-права, warehouseIds/stockCategoryIds. PATCH `resetStockViews:true` удаляет поле и возвращает наследование; команда не хранится |
| `baseRole` | `string?` | SK-8c: только у своей роли (код `r-…`, задаёт сервер, неизменяем) — «права как у»: `user`/`manager`/`accountant`/`director` (не `admin`); права, деньги, permissions и pages — от неё. У встроенных и старых ролей поля нет |
| `warehouseIds` | `string[]?` | WZ: склады (`stockzones._id`), которые видит и меняет роль; объединение; пусто — весь склад. `stockCategoryIds` (СМ.4, категории напрямую) — запасной путь, пока не перенесён скриптом `stockzones-init` |
| `isActive` | `boolean` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

### `Roles` (Роль, MongoDB-формат)

⚠️ **Дубликат `Role`** — другой формат, мигрированный из старой MongoDB-схемы.

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `name` | `string` | — |
| `isSystemRole` | `boolean` | — |
| `status` | `string` | — |
| `permissions` | `string[]` | — |
| `description` | `string` | — |
| `deletedAt` | `Date?` | soft delete |

### `Permissions` (Права доступа)

**Каталог прав доступа (read/write/admin для каждой секции).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `key` | `string` | Уникальный ключ права |
| `section` | `string` | Секция UI |
| `action` | `string` | Действие (read/write/admin) |
| `description` | `string` | — |

### `FeatureFlag` (Фича-флаг)

**Фича-флаги для A/B-тестирования и постепенного rollout.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `key` | `string` | Уникальный ключ |
| `label` | `string` | — |
| `description` | `string` | — |
| `enabledByDefault` | `boolean` | — |
| `category` | `string` | Группировка |
| `isActive` | `boolean` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

### `RateLimitEntry` (Ограничение частоты)

**Запись rate-limiter (Redis/БД).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `key` | `string` | Ключ (userId, IP) |
| `count` | `number` | Текущий счётчик |
| `expiresAt` | `Date` | TTL |


---

### `ClientError` (Ошибка приложения, ОШ2.1)

**Коллекция `clienterrors` (только data-core).** Журнал ошибок «Рабочего места»; без мягкого удаления, TTL 30 дней по `createdAt`. Данных форм, параметров адресов и токенов нет (сервер вырезает/маскирует).

**Коллекции `app_control_runs`, `app_control_daily`, `app_control_monthly` (только data-core, CC-10…13).** Состояние сайта; без мягкого удаления и аудита (запись драйвером). `runs`: прогон с ПК (`date, commit, node, total/green/red, failed[], steps[{step,code,ms,ok,signature,tail≤4 КБ}], receivedAt, keepUntil`), TTL по `keepUntil` (90 дней, с провалом — год). `daily`: `_id` = ГГГГ-ММ-ДД, `m:{ключ каталога: число|null}` (null = нет данных, не 0), `schemaV`, `meta`; 400 дней. `monthly`: `_id` = ГГГГ-ММ, `m:{ключ:{min,max,avg,last,n}}`, `days`; всегда. Каталог ключей — `modules/control/control.catalog.ts`.

**Коллекции `app_control_questions`, `app_control_events`, `app_control_undo` (только data-core, CC-14…16, «Разбор»).** Без мягкого удаления и аудита (драйвер). `questions`: `key` = sha1(type + subject.kind + отсортированные ids + версия правила), `active` (флаг: уникальный частичный индекс `{key:1}` при `active:true`; $in в частичном индексе 4.4 нельзя), `type`, `source{kind:system|ai|script,name,runId}`, `severity` (+ `severityRank` для сортировки), `subject{kind,ids[]}`, `params` (проверенные сервером), `what/need/advice` (по-русски), `options[{code,label,actionId,params,risk,link}]`, `evidenceHash` («Не проблема» возвращает вопрос, только если данные изменились), `seen{first,last,count}`, `status` (open, executing, done, failed, waiting_agent, snoozed, dismissed, resolved_auto, expired), `dueAt`, `snoozeUntil`, `snoozeCount` (≤ 2), `waitUntil` (7 дней «ждёт помощника»), `decision{by,at,option,comment}`, `exec{state,opId,leaseUntil,attempts,error,undoId}`, `closeReason`. Индексы: уникальный частичный `{key}`, `{status,severity}`, `{dueAt}`. `events`: `{questionId,at,by,kind,before,after,note,data}`, индекс `{questionId,at}`, хранятся всегда. `undo`: снимок документов «до» (`docs[{coll,doc}]`), `afterHash` (отпечаток «после» — откат отказывает, если записи менялись), `usedAt`, TTL по `keepUntil` (90 дней).

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `sig` | `string` | Ключ группировки: sha1(name + message без чисел/id + section + url), 16 hex |
| `message` | `string` | ≤ 500 |
| `name` / `stack` | `string?` | ≤ 100 / ≤ 4000 |
| `section` / `action` | `string?` | Раздел (`#раздел`, ≤ 60) / что делал человек (≤ 120) |
| `kind` | `action \| background \| unhandled` | |
| `status` | `number?` | HTTP-код, если ошибка запроса |
| `url` | `string?` | Путь API без query, ≤ 200 |
| `version` / `ua` | `string?` | ≤ 40 / ≤ 300 |
| `userId` / `role` | `ObjectId` / `string` | Кто прислал |
| `createdAt` | `Date` | TTL-индекс 30 дн.; индекс `{sig:1, createdAt:-1}` |
---

## 2. People & Contacts (Люди и контакты)

### `Person` (Контактное лицо)

**Физическое лицо — контакт организации/контрагента.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `lastName` | `string` | — |
| `firstName` | `string` | — |
| `patronymic` | `string` | Отчество |
| `phone` | `string` | — |
| `email` | `string` | — |
| `position` | `string` | Должность |
| `notes` | `string` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

### `Counterparty` (Контрагент)

**Юр. лицо или ИП — контрагент (покупатель, поставщик, подрядчик).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `name` | `string` | Полное наименование |
| `shortName` | `string` | Краткое наименование |
| `legalForm` | `string` | ООО/ИП/АО... |
| `roles` | `string[]` | Роли (`customer`, `supplier`...) |
| `inn` | `string` | — |
| `kpp` | `string` | — |
| `ogrn` | `string` | — |
| `legalAddress` | `string` | — |
| `phone` | `string` | — |
| `email` | `string` | — |
| `bankName` | `string` | — |
| `bik` | `string` | — |
| `checkingAccount` | `string` | ⚠️ `bankAccount` в `Organization` — кандидат на унификацию |
| `isActive` | `boolean` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

### `CounterpartyRole` (Роль контрагента)

**Справочник ролей контрагента (покупатель, поставщик, подрядчик).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `name` | `string` | — |
| `description` | `string` | — |
| `slug` | `string` | — |
| `isActive` | `boolean` | — |

### `OrganizationContact` (Связь организация-контакт)

**M2M-связь между `Organization` и `Person`.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `organizationId` | `ObjectId` | FK → `Organization` |
| `personId` | `ObjectId` | FK → `Person` |

## 3. Organizations (Организации)

### `Organization` (Организация)

⚠️ **Возможный дубликат `Counterparty`** — у обеих похожий набор полей (ИНН, КПП, ОГРН, банк).

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `name` | `string` | — |
| `shortName` | `string` | — |
| `legalForm` | `string` | — |
| `inn` | `string` | — |
| `kpp` | `string` | — |
| `ogrn` | `string` | — |
| `ogrnip` | `string` | Для ИП |
| `ipRegistrationDate` | `Date` | — |
| `passportSeries` | `string` | Для ИП |
| `passportNumber` | `string` | — |
| `passportIssuedBy` | `string` | — |
| `passportIssuedDate` | `Date` | — |
| `phone` | `string` | — |
| `email` | `string` | — |
| `legalAddress` | `string` | — |
| `actualAddress` | `string` | — |
| `postalAddress` | `string` | — |
| `bankName` | `string` | — |
| `bankBik` | `string` | — |
| `bankAccount` | `string` | — |
| `signerName` | `string` | — |
| `signerPosition` | `string` | — |
| `counterpartyRoleIds` | `ObjectId[]` | FK → `CounterpartyRole` |
| `contactPerson` | `string` | — |
| `paymentTermDays` | `number` | Срок оплаты |
| `vatRate` | `number` | Ставка НДС |
| `isActive` | `boolean` | — |
| `type` | `string` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |
| `legalType` | `string` | — |
| `website` | `string` | — |
| `directorName` | `string` | — |
| `registrationDate` | `Date` | — |
| `partyTypes` | `string[]` | Типы сторон |
| `photoIds` | `ObjectId[]` | FK → `Photos` |
| `deletedAt` | `Date?` | soft delete |

### `OrgRole` (Роль организации)

**Справочник ролей организации (покупатель/поставщик/подрядчик).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `name` | `string` | — |
| `slug` | `string` | — |
| `description` | `string` | — |
| `isActive` | `boolean` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

### `Category` (Категория)

**Универсальная иерархическая категория (parent/child).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `name` | `string` | — |
| `parentId` | `ObjectId?` | FK → `Category` (parent) |
| `fullPath` | `string` | Кэш полного пути |
| `sortOrder` | `number` | — |
| `isActive` | `boolean` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

---

## 4. Products & Materials (Продукция и материалы)

> **CATALOG Phase 1 (канон 2026-08-04):** `tasks/TZ-CATALOG-300.md` + Wave 1
> `tasks/TZ-CATALOG-301`…`305`, оркестрация `tasks/CATALOG-WAVE1.md`.  
> Состав: refs+qty в `composition[]`; Product→Product да; Product→raw нет;
> `materialKind` на Material; depth max 8; Excel — desktop Wave 4.

### CATALOG Phase 1 — решения (кратко)

| ID | Правило |
|----|---------|
| D1 | Product → Product (комплекс): qty + `unitPriceOverride`; `isComplex` вычисляемый |
| D2 | Product → Material(raw) запрещён |
| D3 | Детали/метизы/покупные = `Material.materialKind` (без Part) |
| D4 | Depth: корень 0, max child 8; смешанный путь; циклы запрещены |
| F1 | Embedded `composition[]` (не deep-clone) |
| F2 | Фото из Excel — не web Phase 1 |
| Масса | Канон поля: **`weightKg`** |

Целевые поля Material (добавляет TZ-CATALOG-301): `materialKind`
(`raw|part|fastener|purchased|other`), `assortment`, `standardRef`,
`materialGrade`, `weightKg`. Legacy без kind → migration `other`.

C057 (загрузка из PDM, всё необязательное, CRM не читает): `Material` — `pdmCode` (уникален в организации среди заполненных), `pdmAliases[]`,
`pdm{fileId,version,state,path,configuration,syncedAt}`, `dimSource` (`dxf|pdm|manual`), `isProfile` (сортамент), `profileId` (формат → сортамент),
`isDefaultFormat`, `scrapFactor` (≥ 1), `needsName`; `ProductModule`, `Product` — `pdm{…}`, `needsName`. Файлы PDF/DXF — коллекция `pdmfiles`. Журнал загрузок — `pdmimports` (дерево, план, найденные записи с `updatedAt`, решения, итог; `status` planned|applied).

Целевой состав (302+): `CompositionLine` с `_id`, `lineType`, `refId`,
`quantity`, `sortOrder`, …; ≤1000 строк; единственный write после 304.

### `Material` (Материал)

**Глобальный справочник материалов.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `name` | `string` | — |
| `article` | `string` | **Артикул** — пользовательский/внешний код (код поставщика, каталог клиента). Опционально, может повторяться. |
| `sku` | `string` | **Внутренний код материала** — уникальный системный идентификатор для поиска и связей. Mongo: `unique: true, sparse: true, index: true` — уникальность гарантируется сервером (E11000 → 409). Опционален: заполняется вручную или генерируется сервером (см. TZ-MATERIALS-307). |
| `unit` | `string` | Единица измерения |
| `unit` | `string` | Единица измерения |
| `category` | `string` | Категория (legacy) |
| `categoryId` | `ObjectId` | FK → `Category` (тип `material`) |
| `description` | `string` | — |
| `price` | `number` | Цена (legacy) |
| `pricePerUnit` | `number` | Цена за единицу. Всегда в **RUB** — поле валюты отсутствует (см. политику ниже). |
| `stockQty` | `number` | ⚠️ **LEGACY (deprecated)** — остаток. Создание/редактирование материала не отправляет это поле (TZ-MATERIALS-304). Складской домен (`StorageItem`, склад/приходы/расходы) удалён в рамках задачи H; поле сохранено в schema/DTO только для backward compatibility старых записей/API и не является источником истины. |
| `dimensions` | `Dimension[]` | Габариты (см. `Dimension`). Массив, не объект. |
| `mainPhotoId` | `ObjectId?` | FK → `Photo`. Главное фото (используется в карточках). Выбирается галочкой из `photoIds[]`. |
| `photoIds` | `ObjectId[]` | FK → `Photos` |
| `supplierId` | `ObjectId?` | FK → `Organization` (только организации с флагом `type: 'supplier'`) |
| `notes` | `string` | — |
| `typeName` | `string?` | C043: ручной тип позиции («Соединитель», «Труба») — переопределяет тип, вычисленный из названия. Поле только data-core (CRM не читает, схема kppdf не меняется); пусто — тип вычисляется клиентом из названия. |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |
| `deletedAt` | `Date?` | soft delete |

#### Подсхема `Dimension` (внутри `Material.dimensions[]`)

**Массив габаритов материала. Каждый элемент описывает ОДИН измеряемый параметр (длина / ширина / высота / толщина / диаметр / глубина) с признаком неизменяемости.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `type` | `string` | Вид размера: `length` / `width` / `height` / `thickness` / `diameter` / `depth` |
| `value` | `number` | Числовое значение в мм |
| `isImmutable` | `boolean` | Если `true` — размер **нельзя изменить** downstream (например, толщина листа металла). При создании продукции/модуля это поле блокируется на редактирование. |

**Семантика `isImmutable`:**
- `true` — параметр **жёстко привязан** к материалу (толщина листа 2 мм — её нельзя «раскатать»).
- `false` — параметр можно менять downstream (длина и ширина листа могут резаться под нужный модуль).

**Пример (лист металла 2×3 м, толщина 2 мм):**
```
dimensions: [
  { type: 'length',    value: 3000, isImmutable: false },
  { type: 'width',     value: 2000, isImmutable: false },
  { type: 'thickness', value: 2,    isImmutable: true  }
]
```

### `Product` (Продукция)

[C350](crew/C350-offer-drafts/TZ.md). У черновика из КП поле `draftIdentity` хранит SHA-256 нормализованных названия, характеристик и единицы. Первые 24 шестнадцатеричные цифры задают `_id`, первые 16 с префиксом `КП-` дают внутренний код. Поле `draftOrigin` хранит `projectId` (ObjectId) и `sourceKey` строки. Фото остаётся в `offerprojectfiles`. Операции из разных проектов сериализуются через `counters` с ключом `offer-projects / product-drafts / 0` в той же транзакции, что вставка изделия и привязка строки в `offerprojects`.

**Карточка продукции с BOM-связями и атрибутами.**

C344. Встроенная часть `parts[]` с локальным `_id` может ссылаться на `productParts` (partId) либо категорию склада (categoryId). Элемент `composition[].placements[]` задаёт partRowId из этого же изделия, quantity и список разрешённых alternativeIds того же вида. Отсутствие partRowId означает позицию без части. Сумма количеств размещений равна quantity строки. У нового варианта builderSelectionHash позволяет узнать повторный выбор внутри семейства.

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `name` | `string` | — |
| `sku` | `string` | — |
| `kind` | `string` | Вид (good/service) |
| `productType` | `string` | Тип (legacy) |
| `unit` | `string` | — |
| `categoryId` | `ObjectId` | FK → `Category` (тип `product`) |
| `subcategory` | `string` | — |
| `status` | `string` | — |
| `listPrice` | `number` | Прайсовая цена |
| `basePrice` | `number` | Базовая цена |
| `costPrice` | `number` | Себестоимость |
| `cost` | `number` | (legacy) |
| `defaultMarkupPercent` | `number` | — |
| `stockQty` | `number` | Остаток |
| `description` | `string` | — |
| `notes` | `string` | — |
| `photos` | `string[]` | URLs (legacy) |
| `photoIds` | `ObjectId[]` | FK → `Photos` |
| `height` / `length` / `width` | `number` | Габариты |
| `weight` / `weightKg` | `number` | ⚠️ Дубликат |
| `dimensions` | `object` | — |
| `materials` | `array` | Связанные материалы |
| `material` | `string` | Основной материал |
| `installation` | `string` | Монтаж (legacy) |
| `purpose` | `string` | Назначение |
| `ralCode` | `string` | RAL-цвет |
| `hasPassport` | `boolean` | — |
| `hasDrawing` | `boolean` | — |
| `copiedFromProductId` | `ObjectId` | Для дублей продукции |
| `productModuleIds` | `ObjectId[]` | FK → `ProductModule` |
| `isActive` | `boolean` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |
| `deletedAt` | `Date?` | soft delete |

### `ProductPhoto` (Фото продукта)

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `productId` | `ObjectId` | FK → `Product` |
| `url` | `string` | — |
| `caption` | `string` | Подпись |
| `isMain` | `boolean` | — |
| `sortOrder` | `number` | — |
| `createdAt` | `Date` | — |

### `ProductModule` (Модуль продукции)

**Модуль в составе продукта (для модульной продукции).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `productId` | `ObjectId` | FK → `Product` |
| `name` | `string` | — |
| `article` | `string` | — |
| `width` / `height` / `depth` | `number` | — |
| `weight` | `number` | — |
| `image` | `string` | — |
| `sortOrder` | `number` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

### `ModuleWorkType` (Вид работ модуля)

**Связь модуля с видом работ + оценка часов.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `moduleId` | `ObjectId` | FK → `ProductModule` |
| `workTypeId` | `ObjectId` | FK → `WorkType` |
| `estimatedHours` | `number` | — |
| `sortOrder` | `number` | — |

### `ModuleMaterial` (Материал модуля)

**Материалы, используемые в модуле.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `moduleId` | `ObjectId` | FK → `ProductModule` |
| `name` | `string` | — |
| `quantity` | `number` | — |
| `unit` | `string` | — |
| `isPurchased` | `boolean` | Закупается отдельно? |

### `ProductPassport` (Паспорт продукции)

**Паспорт изделия (документ с характеристиками).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `productId` | `ObjectId` | FK → `Product` |
| `passportNumber` | `string` | — |
| `productCode` | `string` | — |
| `warrantyCode` | `string` | — |
| `date` | `Date` | — |
| `name` / `category` / `article` | `string` | Кэш для отчётов |
| `height` / `length` / `width` / `weight` | `number` | — |
| `description` | `string` | — |
| `installationSite` | `string` | — |
| `supplier` | `string` | — |
| `photo` | `string` | — |
| `isActive` | `boolean` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

### `Photos` (Хранилище фото)

**Централизованное хранилище всех фото (варианты, разные размеры).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `storageUrl` | `string` | URL оригинала |
| `originalFilename` | `string` | — |
| `variant` | `string` | thumb/medium/full |
| `mimeType` | `string` | — |
| `sizeBytes` | `number` | — |
| `widthPx` / `heightPx` | `number` | — |
| `parentPhotoId` | `ObjectId?` | Родительский вариант |
| `linkedPhotoId` | `ObjectId?` | Связанное фото |

⚠️ **Нет `id`, `createdAt`, `updatedAt`** — нужен PK.

### `AttributeDefinition` (Определение атрибута)

**EAV: определение настраиваемого атрибута сущности.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `entityType` | `string` | К какой сущности |
| `categoryId` | `ObjectId?` | FK → `Category` |
| `name` | `string` | Системное имя |
| `label` | `string` | Отображаемое |
| `type` | `string` | string/number/date/... |
| `unit` | `string` | — |
| `options` | `array` | Для enum |
| `required` | `boolean` | — |
| `sortOrder` | `number` | — |
| `isActive` | `boolean` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

### `EntityAttributeValue` (Значение атрибута)

**EAV: значение настраиваемого атрибута для конкретной сущности.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `entityType` | `string` | — |
| `entityId` | `ObjectId` | PK сущности |
| `attributeId` | `ObjectId` | FK → `AttributeDefinition` |
| `value` | `any` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

⚠️ **Нет `id` PK** — кандидат на добавление.

### materialprices — история закупочных цен (2026-10-28, только data-core)

Строка = факт цены за единицу: `materialId, supplierId, supplierName, price` (без НДС), `vatRate` (20 по умолчанию), `priceWithVat, unit, qty, currency` (RUB), `date` (дата счёта), `source` (invoice_issued | invoice_paid | manual | import), `invoiceId, requestId, salesOrderId, createdBy`. Индексы: {materialId,date:-1}, {supplierId,date:-1}, уникальный {requestId,source} (sparse). В `materials` добавлены `lastPrice, lastPriceDate, lastSupplierId, lastSupplierName` (общая с CRM коллекция — только новые поля). Себестоимость — по средней (решение по умолчанию).

## 5. Production (Производство)

### `WorkType` (Вид работ)

**Справочник видов работ (сварка, покраска, сборка...).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `name` | `string` | — |
| `section` | `string` | Раздел UI |
| `description` | `string` | — |
| `isActive` | `boolean` | — |
| `department` | `string` | Цех/отдел |
| `defaultDurationHours` | `number` | — |
| `workCenterId` | `ObjectId` | ⚠️ FK → `WorkCenter` — коллекция/модуль удалены (задача H); поле никогда не популейтится, оставлено только в schema для backward compatibility |
| `hourlyRate` | `number` | Ставка по умолчанию |
| `days` | `number?` | Календарные дни для Gantt-оценки. Null допустим (срок неизвестен — stuck path, TZ-PRODUCTION-302); >0 при заполнении |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

## 6. Finance (Финансы)

### `Setting` (Настройка)

**Глобальные настройки приложения (key-value).**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `key` | `string` | Уникальный ключ |
| `value` | `any` | — |
| `description` | `string` | — |
| `group` | `string` | Группировка |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

---

## 7. System & Activity (Системные и история)

### `StatusWorkflow` (Workflow статусов)

**Определение переходов между статусами для конкретной сущности.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `entityType` / `entity` | `string` | ⚠️ Дубликат |
| `name` | `string` | Название workflow |
| `statuses` | `array` | Список статусов |
| `transitions` | `array` | Переходы |
| `fromStatus` / `toStatus` | `string` | — |
| `roles` | `array` | Роли, доступные для перехода |
| `isActive` | `boolean` | — |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

### `EntityStatus` (Статус сущности)

**Каталог статусов для конкретного типа сущности.**

| Поле | Тип | Комментарий |
|------|-----|-------------|
| `id` | `ObjectId` | PK |
| `entityType` | `string` | — |
| `statusId` | `string` | — |
| `label` | `string` | — |
| `color` | `string` | HEX |
| `icon` | `string` | — |
| `sortOrder` | `number` | — |
| `isInitial` | `boolean` | Начальный статус |
| `isFinal` | `boolean` | Финальный статус |
| `createdAt` | `Date` | — |
| `updatedAt` | `Date` | — |

## ⚠️ Дубликаты и аномалии

### Дублирующиеся сущности (нужно консолидировать)

| Сущность 1            | Сущность 2              | Что общего                  | Рекомендация                                                       |
|------------------------|--------------------------|------------------------------|--------------------------------------------------------------------|
| `Role`                 | `Roles`                  | Роль                         | Оставить одну (`Role`), мигрировать                                |
| `Organization`         | `Counterparty`           | Юр. лицо                     | Решить: это разные сущности или одна?                              |

### Потенциально избыточные поля внутри одной сущности

| Сущность           | Поле 1              | Поле 2              | Комментарий                                |
|--------------------|----------------------|---------------------|--------------------------------------------|
| `User`             | `passwordHash`       | `password`          | ⚠️ Дубликат — удалить `password`           |
| `User`             | `role`               | `permissions`       | Возможно, лучше только `role`              |
| `Material`         | `category`           | `categoryId`        | Legacy + новый                             |
| `Material`         | `price`              | `pricePerUnit`      | Legacy + новый                             |
| `Product`          | `cost`               | `costPrice`         | Legacy + новый                             |
| `Product`          | `weight`             | `weightKg`          | Дубликат                                   |
| `Product`          | `listPrice`          | `basePrice`         | Возможно дубликат                          |
| `StatusWorkflow`   | `entityType`         | `entity`            | Дубликат                                   |
| `Counterparty`     | `checkingAccount`    | `Organization.bankAccount` | Унифицировать название          |

### Сущности без `id` PK (нужен PK)

- `EntityAttributeValue`
- `Photos`

### Сущности без `createdAt` / `updatedAt`

- `CounterpartyRole`

---

## Сводная статистика

- **Сущностей:** 28
- **Доменов:** 7
- **Дубликатов пар:** 2 (`Role`/`Roles`, `Organization`/`Counterparty`)
- **Сущностей без PK `id`:** 2 (`EntityAttributeValue`, `Photos`)
- **Сущностей без `createdAt`/`updatedAt`:** 1 (`CounterpartyRole`)
- **Потенциально избыточных полей внутри entity:** 9

---

_Документ сгенерирован автоматически. При внесении изменений в модель — обновляйте соответствующие секции этого документа._


## Concurrency & Transactions

Write-paths, которые должны быть all-or-nothing, используют MongoDB-транзакции
через общий хелпер `SessionRunner` (`backend/src/common/db/session-runner.ts`).
Требуется Replica Set (есть в `docker-compose.yml`).

- **Текущие пользователи (KEEP):** `common/eav/eav.service.ts`,
  `common/snapshot/snapshot.helper.ts`, `modules/category`,
  `modules/counter`, `modules/device-enrollment`.
- **Паттерн:** транзакция открывается в сервисе-владельце; вложенные сервисы
  принимают опциональный `externalSession?: ClientSession` и НЕ открывают
  собственный `startSession`/`withTransaction` (избегаем вложенных транзакций).
- _Примечание:_ исходные инвентарные пути (`shipment.dispatch`,
  `purchase-order.receive`, `order.ship`, `stock-movement`, `reservation`)
  удалены в рамках задачи H; хелпер остался платформенным механизмом
  атомарных записей для KEEP-доменов.


## Деньги (2026-10-19)

### `Income` (Доход — строка заказа) — коллекция `incomes`, модуль `modules/incomes`
| Поле | Тип | Заметки |
|--|--|--|
| orderId | ObjectId → salesorders | шапка заказа (З.1); поля шапки ниже — кэш, истина — шапка |
| lineNo | number | № позиции в заказе (при создании с orderId — следующий) |
| orderNo | string | № заказа (кэш шапки) |
| customer | string | заказчик текстом (карточки контрагентов — фаза 4) |
| companyId | ObjectId → organizations | наша компания (`isOurCompany`: СИЮ / ССЮ) |
| paymentForm | string | б/р, нал… |
| title | string, обяз. | наименование |
| qty, unit, unitPrice | number, string, number | |
| amountManual | number | «доход вручную» — важнее qty × unitPrice |
| productId | ObjectId → products | изделие «Продукции» (БЗ-5); при создании без него — подбор по короткому названию |
| lineType | product \| new_product \| service | тип позиции; нет — старая запись |
| serviceId | ObjectId → dict_values (dict=services) | услуга из справочника «Услуги»; не путать с worktypes |
| productRequestId | ObjectId → productrequests | заявка на новое изделие |
| kind, color | string | «Вид», «Цвет» листа |
| size | string | размер — вариант изделия (БЗ-5) |
| shipDate, paidDate | Date | отгрузка; paidDate — дата ПОЛНОЙ оплаты (вычисляется из `payments`; у старых записей без `payments` — оплачено целиком) |
| payments | [{date, amount, method, note}] | платежи по позиции (В-4); method: нал / безнал / карта |
| paidAmount | number | вычисляется: Σ платежей (старая запись с paidDate = amount); `debt` = amount − paidAmount в ответе API |
| notes | string | |
| **amount** | number | вычисляется сервисом: amountManual ?? qty × unitPrice |
| **reportDate** | Date | вычисляется: paidDate ?? shipDate — дата в платёжном календаре |
| clientUid, sheetSource, sheetKey, syncHash, editedInApp, source | | повтор / синхронизация таблиц (как у заявок) |
| importKey | string | ключ импорта Excel «компания\|номер\|наименование\|ед.» (`scripts/import-orders-xlsx.js`) |
| deletedWithOrder | boolean | удалена вместе с заказом — вернётся при его восстановлении |
| deletedAt, createdBy, createdAt, updatedAt | | soft-delete, аудит |

### `Shipment` (Отгрузка заказа) — коллекция `shipments`, модуль `modules/shipments` (ОТГ)

`orderId`, `seq` + `number` («ОТГ-<№ заказа>-<seq>», unique (orderId, seq)), `date`, `lines[{incomeId, title, unit, qty}]`, `whoId/whoName`, `reason?`, `note?`, `docNo?`, `receiver?`, `deletedAt/deletedById/deletedByName` (отмена). Остаток позиции не хранится: `incomes.qty` − Σ `lines.qty` неудалённых. Этап заказа `partly` (Частично отгружен) — между `ready` и `shipped`. `productpassports.incomeId` — позиция заказа (необязательно).

### `SalesOrder` (Заказ заказчика — шапка) — коллекция `salesorders`, модуль `modules/salesorders` (TASKS З.1)
Имя `orders` занято CRM kppdf — не трогаем. Позиции — `incomes` с `orderId`.
| Поле | Тип | Заметки |
|--|--|--|
| orderNo | string | № как в документе («34», «110-П», «10 Новороссийск»); уникален внутри нашей компании |
| companyId | ObjectId → organizations | наша компания (СИЮ / ССЮ); пусто — не определена (Спортсет, З.9) |
| customer, title | string | заказчик, предмет заказа/контракта |
| paymentForm | string | б/р, б/р 30%… |
| contractNo, contractDate | string, Date | контракт |
| shipDate, productionDeadline, deliveryDeadline | Date | отгрузка, срок изготовления, окончание поставки |
| stage | enum | new → production → ready → shipped → closed (+ cancelled); «в работе» = new/production/ready, «выполненные» = shipped/closed |
| notes | string | |
| importKey | string, unique sparse | «компания\|номер» (`order-key.ts`); ставится при создании и не меняется — по нему лист «Заказы» и импорт находят шапку |
| clientUid, source, editedInApp, importFiles | | повтор; google-sheets / import-xlsx; правилась в приложении — лист берёт поля из шапки |
| deletedAt, createdBy, createdAt, updatedAt | | soft-delete (вместе с позициями), аудит |
| priority | enum | ПРЖ-3: urgent / high / normal / low; нет = обычный; в кэш позиций не копируется |

### `DesignTask` (задача «Проектирования») — коллекция `designtasks`, модуль `modules/design` (ПРЖ-3)
Чертежи под позицию заказа или свободная задача. Срок и приоритет заказа в задачу не копируются — берутся при выдаче; цен нет.
| Поле | Тип | Заметки |
|--|--|--|
| seq | number | сквозной номер, код «D-N» (`nextSeq('DesignTask','D')`), unique |
| status | enum | queue / work (нужен исполнитель) / done / paused (нужна причина `pauseReason`) |
| orderId, incomeId, productId | ObjectId | заказ, позиция (incomes), изделие (products); у свободной задачи пусто |
| assigneeId | ObjectId → persons | исполнитель |
| title, note | string | своё название (иначе «Чертежи <артикул> ЗНП <№ заказа> поз <№>»), заметка |
| manual | {deadline?, priority?} | свои срок и приоритет; пусто — из заказа (срок изготовления → отгрузка) |
| completedAt, completedBy | Date, ObjectId | при done; пустой `products.designerId` получает исполнителя |
| openIncomeId | ObjectId | замок «одна открытая задача на позицию» (= incomeId, пока не done и не удалена), unique sparse |
| photoIds | [ObjectId] → photos | фото задачи (до 20); необязательное |
| moduleReady | [{lineId, stamp}] | готовность вхождения модуля. Метка связана с актуальным составом и видами работ |
| stickers | Mixed `{<_id стикера>: число \| id состояния}` | значения стикеров, пишутся точечно; необязательное |
| deletedAt | Date | корзина |

### `DesignSticker` (стикер доски) — коллекция `designstickers`, только data-core
`boardKey` ('main'), `key`, `label`, `kind` (system / number / state), `systemField` (assignee, deadline, priority, order, product), `unit`, `states[{id,label,color}]`, `visible`, `order`, `deletedAt`. Unique `{boardKey,key}` partial `deletedAt:null`. Системные — сид, не удаляются, только скрываются.

### `DesignOrder` (заказ на доске проектирования) — коллекция `designorders`, только data-core
Метка «заказ взят на доску»: `orderId` (unique, индекс без `deletedAt`), `addedBy`, `addedAt`, `deletedAt` («убрано»; повторное добавление снимает). В `salesorders` поля нет.

### `SupplierContract` (договор поставщика) — коллекция `suppliercontracts`, только data-core
`supplierId` (Organization, обяз.), `supplierName` (снимок), `no` (≤100, обяз.), `date` (обяз.), `subject` (≤300), `validTo`, `amount` (≥0, справочно), `fileIds[]` (photos), `status` active|closed, `createdBy`, `deletedAt`. Индексы: `{supplierId,deletedAt}`, уникальный частичный `{supplierId,no}` при `deletedAt:null`. Связь: `supplyinvoices.contractId` (необязательно). Договоры покупателей (`salesorders.contractNo`) — отдельно.

### `SupplyInvoice` (счёт поставщика) — коллекция `supplyinvoices`, только data-core
C165: optional `undatedPaymentEvidence` хранит state pending/resolved/revoked, RUB/sourceAmount/payerCompanyId, basisHash и frozen allocations, reason/fileIds, confirmedAt/By/sourceVersion, resolution paymentId либо revoke reason/author/time. `undatedPaymentCommands[]` — скрытые receipts UID/hash/action/time/author + снимок evidence; одинаковая старая команда не активирует подтверждение повторно. Без defaults/миграции общей supplyrequests. Pending не является ledger-фактом, paymentAccountingVersion=1 не устанавливает, paid/balance API=null; явная полная dated-оплата разрешает evidence атомарно с обычным C158 ledger. В whole detail `undatedPaymentEvidence.files` — вычисленные активные Photos по evidence.fileIds, не новое хранение и не общий invoice.fileIds; partial/noMoney их не получают. Подробный контракт — C165/TZ.md и MAP §C165.
`no` (≤100), `date`, `supplierId` (Organization, обяз.), `supplierName` (снимок), `payerCompanyId` / `payerName` (наша компания), `amount` (**производная**: сумма `priceHint` неудалённых и неотменённых строк), `status` draft|issued|paid|cancelled, `paidAt`, `contractId`, `fileIds[]` (photos), `createdBy`, `deletedAt`. Служебные: `version` (оптимистическая блокировка, +1 на каждую правку), `mergeLog[]` ({at, by, fromId, strategy, moved, skipped, replaced}; `by` необязателен), `mergedInto` (в какой счёт склеен), `duplicateOf` / `duplicateReason` (осознанный дубль № у поставщика). Строки — `supplyrequests.invoiceId`; `priceHint` строки счёта = сумма по строке. `orderedQty`, `unitPrice` и `lineAmount` (= priceHint) — вычисленные поля API. Для приёмки по счёту `supplyrequests.receiptOrderedQty` сохраняет плановое количество до первого прихода. После частичного прихода `qty` хранит остаток, `receivedQty` — принятый объём; рублёвая цена единицы считается по исходному количеству. Для закрытой исторической строки с разным фактом и `qty` без известного плана API возвращает `orderedQty: null` и `unitPrice: null`. Откат связанного прихода возвращает достоверный план и прекращает хранить снимок. После оплаты строки можно менять по сумме/количеству и добавлять позиции до первой приёмки любой строки. Первая приёмка фиксирует финансовые поля всего счёта. После неё доступны правки файлов, договора, номера и даты, а поставщика исправляют отдельной командой C302. Удалять строки оплаченного счёта и объединять оплаченные счета нельзя.

C302 хранит в `supplyrequests` необязательные снимки `{supplierId, supplierName}`. `receiptSupplier` закрепляет поставщика приходной истории, `legacyPaymentSupplier` — старого платёжного факта, если у счёта нет отдельного снимка оплаты. При повторном исправлении эти поля сохраняют исходные значения. [Команда и условия](MAP.md#c302--исправление-поставщика-счёта).

### `SupplyRequest.invoiceDate` (общая с kppdf `supplyrequests`)
Необязательное `Date` — дата счёта поставщика; расход в платёжном календаре ложится на неё. Раньше лежала строкой в `sheetExtra.invoiceDate`.

### Платёжный календарь — без своих таблиц
Расход = `supplyrequests` (invoiceDate, priceHint — сумма строки с НДС, companyId; status ≠ cancelled). Доход = `incomes` (amount > 0, reportDate). Всё, где чего-то не хватает, — в `/api/finance/needs-fill`.

## ProductPassport — поля паспорта v2 (БЗ-6, 2026-10-22)

Коллекция `productpassports` общая с kppdf — поля только добавлены, все необязательные; истина — `product-passport.schema.ts`, ТЗ — [PASSPORTS-V2.md](PASSPORTS-V2.md) §3.4.

| Поле | Тип | Смысл |
|--|--|--|
| `passportCategory` | `string` | DIO / DSP / TRN / WRK / MAF; пусто — паспорт v1 |
| `elements`, `materialIds` | `ObjectId[]` | записи справочников `dict_values` (`passportElements`, `passportMaterials`) |
| `installationTypeId` | `ObjectId` | `dict_values` (`passportInstall`) |
| `isKit` | `boolean` | поставляется разобранным |
| `ageFrom`, `ageTo`, `heightMin`, `heightMax`, `weightMax`, `maxUsers`, `fallHeight`, `siteLength`, `siteWidth`, `serviceLifeYears` | `number` | ограничения и техданные |
| `certificate` | `{ number, until, hasEac }` | сертификат / декларация |
| `manufacturerOrgId` | `ObjectId` | изготовитель, если не поставщик |
| `textSnapshot` | `object` | собранный текст на момент выдачи (разделы, описание, правила, ТО, монтаж, нормативы; правленые пункты — `edited`, `original`) |
| `note` | `string` | лист «Для заметок» (и v1) |
| `images[].kind` | += `overview_callouts`, `nameplate`, `safety_zone`, `foundation`, `holes`, `assembly`, `bom_item`; `images[].refCode` | |
| `foundationDepth` | Глубина Г от линии земли до низа опоры, мм | Берётся из `products.passportDefaults.foundationDepth`. iLogic записывает её вместе с габаритами через PATCH изделия. Под схемой печатается только положительное значение. |
| `bom[]` | += `size`, `mass`, `photoId` | |

Связанное: `productpassports.textChoices` и `products.passportDefaults.textChoices` ({id раздела: id конечного варианта} — выбор воронки по дереву `dict_values` dict `passportPhrases`: `parentId`, `section`, `text`, `categories`, `allCategories`, `order`, `required`, `isDefault`, `installTypeId`, `slot`, `funnelV`), `products.passportDefaults` (значения по умолчанию у изделия каталога), `passporttemplates.category` (версия текста категории), справочники `dict_values` группы «Паспорта» (`passportCategories`, `passportStandards`, `passportElements`, `passportMaterials`, `passportDefects` (+`photoId`), `passportInstall`, `passportStyle`).

C132: `textSnapshot.refs` хранит устойчивую запись источника; `fieldEdits` — локальные изменения строк. В `dict_values` для паспортных текстов добавлено служебное `passportTextMoves`: объект `{поле_SHA256(исходного текста): текущий текст}`, максимум 500 ключей, сохраняется атомарно с текстом. Это позволяет повторить перенос из прежнего снимка; обычный редактор справочника поле не показывает и не стирает. В существующей `counters` ключ `entity=passport-template-write, prefix=texts, year=0` сериализует транзакции версий шаблонов.

### Дополнения 2026-10-22 (БЗ-6 Э9)

| Где | Поле | Смысл |
|--|--|--|
| `organizations` | `fullName` | полное наименование для документов (паспорт: титул, талон; КП); нет — `name` |
| `productpassports` | `schemeSource` | `standard` (по умолчанию) — стандартные схемы способа установки, где своих нет; `own` — только свои |
| `dict_values` (`passportCategories`) | `requiredFields` | обязательные поля категории, по строке ключ поля |
| `dict_values` (`passportInstall`) | `schemesFoundation`, `schemesHoles`, `schemesMounting` | id фото стандартных схем узлов |
| `dict_values` (`passportDefects`, `passportStyle`) | `photoId` | id фото (в приложении — загрузка) |
| `passporttemplates` | `category = ALL_V2` | общая часть «Для всех» паспорта v2 (отдельно от шаблона PDF v1) |
### Дополнения 2026-10-24 (Фаза МИ — материалы изделия таблицей)

| Где | Поле | Смысл |
|--|--|--|
| `products` | `materialsSpec` | только data-core (CRM не читает): `{ rows: [{ materialId: ObjectId → passportMaterials, sizes: string[] (без «мм», одно написание: ∅89×3, 2), partIds: ObjectId[] → passportParts }], coatingIds: ObjectId[] → passportMaterials (kind coating) }`; пусто — `null`. Текст «Изготовлено из… Состоит из… <фраза покрытия>» собирается `common/catalog/materials-text.ts` |
| `productpassports` | `materialsSpec` | только data-core: та же форма, что у `products.materialsSpec`; снимок таблицы изделия с правкой (форма паспорта, «Подставить из изделия»); нет — у паспорта своей таблицы нет. У выпущенного меняется только «Новой редакцией» (прежняя — в `revisions[].data`) |
| `dict_values` (`passportMaterials`) | `kind`, `genSingular`, `genPlural`, `sizeTemplate`, `phrase` | material / coating (пусто — material); род. п. ед. / мн. ч. (по числу размеров); шаблон размера с `{sizes}` («толщиной {sizes} мм»); фраза покрытия |
| `dict_values` (`passportSortament`) | `name`, `material` | размер без «мм» + код материала (`passportMaterials.code`); дубль — пара «материал + размер» |
| `dict_values` (`passportParts`) | `name`, `genSingular`, `genPlural`, `categories` | часть изделия; в тексте — род. п. мн. ч. («Состоит из стоек…») |
| `productpassports` | `printFile` | только data-core (C062, CRM не читает): `{ path, originalName, uploadedAt, uploadedBy? }` — свой PDF номера. В API путь не отдаётся: `printFile: { name, hasFile }`, `printSource: file\|app`. Нет файла — PDF собирает сайт |


**C236 — упражнение.** `products.passportDefaults.exerciseInstructions?` и захваченная копия `productpassports.exerciseInstructions?`: `{initialPosition,movement,muscles}`, три непустые plain-text строки суммарно≤4000. В `textSnapshot.exerciseInstructions` копия дополнена `source:{kind:"product",productId}`. Capture только в новых create/template; модельные edit/clear не меняют сохранённые draft/issued. Редактор только шаблон/CAS, прямой Create/Update instance payload400; legacy смена SKU при сохранённой инструкции409 с предложением создать новый паспорт.

**C241 — установка при импорте Inventor.** Новых коллекций/полей установки не добавлено: подтверждённый `confirmed.installationTypeId` сохраняется в существующий `products.passportDefaults.installationTypeId`; уже существующий legacy `products.installationTypeId` синхронизируется в той же транзакции, отсутствующий root не создаётся. У `productpassports.installationTypeId` остаётся смысл собственного снимка; импорт не переносит экземпляр на другую установку. Для новой редакции issued прежний ID сохраняется в `revisions[].data` вместе с изображениями/снимками. Отсутствующий/неизвестный способ старого экземпляра не подменяется новым default при чтении там, где существующие правила требуют установку; категории legacy без такого требования не получают нового запрета. [C241](crew/C241-inventor-installation-choice/ARCH-PLAN.md).

### ФОТ и «Старт учёта» (2026-10-28, модули `payroll`, `finance`)
- `payroll_timesheets` {personId, month `ГГГГ-ММ`, hours?, days?, normDays?, note?, deletedAt} — табель; уникально (personId, month).
- `payroll_payments` {personId, companyId → organizations, date, amount, kind advance|salary|bonus|other, month, note?, createdBy, deletedAt} — выплаты «на руки».
- `finance_settings` — одна запись `{key:'finance', startDate, openingBalance:{<компания>: ₽}}` — старт учёта.
- `persons.companyId` — наша компания, платящая зарплату (ставка и график — `salaryKind/salaryRate/payoutScheduleId`, как и раньше).
- Начисление = ставка × часы (почасовая) или оклад (полный / дни ÷ норма). Календарь: расход = оплаченные заявки (`paid`, `paidAt`) + `payroll_payments`; доход = `incomes.payments`.

**`categories.passportKindId`** (C100, 2026-11-13): необязательный id вида изделия группы (`dict_values` dict `passportKinds`: `name`, `passportCategory`, `elementIds[≤3]`, `purposeLeafId`, `notes`); пишется сырым `$set`, CRM поле не читает. Изделие: `products.passportDefaults.kindId` (строка) — своё главнее вида группы; цепочка элементов, назначения и категории — `common/passport/kind.ts`.

**`categories.passportCategory`** (PASSPORT-CATEGORY, 2026-10-29): необязательный код типа паспорта (в интерфейсе «Тип паспорта», ключ passportCategory) группы/раздела (DIO, DSP, TRN, WRK, BLG). Изделие наследует: своя `products.passportDefaults.passportCategory` (вручную, главнее) → группа → раздел → запасной `passportCategories.catalogNames`. CRM поле не читает.

### `WorkTask` (задание «В работе») — коллекция `worktasks`, модуль `modules/work` (AUDIT-PRODUCTION шаги 0–2, 2026-10-29)
Одна общая карточка на позицию заказа и по отдельному заданию для каждого переданного модуля. Шаги — сохранённый маршрут изделия или модуля. Только data-core.

| Поле | Тип | Заметки |
|--|--|--|
| seq | number | сквозной номер, код «W-N» (`nextSeq('WorkTask','W')`), unique |
| status | enum | waiting (ждёт запуска) / work (идёт шаг) / done / cancelled (причина `cancelReason`) |
| incomeId, orderId, productId | ObjectId | позиция (incomes), заказ, изделие (products) |
| route | [{workTypeId | null, name, lineId?, note?}] | снимок маршрута на момент запуска; `workTypeId: null` — общая работа «Изготовление» (`generic: true`) |
| stepIndex | number | null | null — ждёт; 0..n-1 — идёт шаг; n — готово |
| stepKey | string | колонка текущего шага: id вида работ, `generic` или '' (для фильтра и счётчиков) |
| assigneeId, note | ObjectId → persons, string | исполнитель (необязательно), примечание |
| startedAt, completedAt, completedBy | Date, Date, ObjectId | |
| moves | [{at, by?, from, to}] | история движения, последние 100 |
| openIncomeId | ObjectId | уникальный ключ для активного задания на позицию целиком |
| moduleWork, moduleKey | object, string | снимок модуля с исходной D-задачей, вхождением в составе, количеством и деталями. Уникальный разреженный индекс по moduleKey предотвращает повторный выпуск |
| hold | object | пауза или нехватка материалов с причиной |
| photoIds | [ObjectId] → photos | первое фото показывается как главное |
| deletedAt | Date | корзина |

Обсуждения задач хранятся в `designnotes` и `worknotes`. Фото, приложенные к сообщению, указаны в `photoIds` сообщения. Самостоятельные загрузки входят в фото и историю задачи.

**Новые необязательные поля в общих с CRM коллекциях** (CRM их не читает и не пишет; существующие поля не менялись):
- `persons.workTypeIds[]` → `worktypes` — несколько видов работ сотрудника. Старое `workTypeId` пишется синхронно первым значением; нового нет — читать старое (`common/catalog/person-work-types.ts`). Правка — `PATCH /dicts/persons/:id` с `workTypeIds: [id…]` (форма со старым одиночным `workTypeId` чужие виды работ не стирает: меняется только если первое значение другое).
- `products.workTypes[]` = `{workTypeId → worktypes, partRowId? → parts._id (нет — «Изделие целиком»), hours? (норма на 1 шт.), lineId? → composition[]._id, note?, checked, checkedBy, checkedAt}` — маршрут изделия («Как делается»); порядок массива = порядок работ; уникальна пара (вид работ, часть). `products.parts[]` = `{_id, partId → dict_values productParts, name, qty, lineId?, checked, checkedBy, checkedAt}` (C041, только data-core). Маршрут модуля (`productmodules.workTypes`) не менялся — только подсказка. Правка — `PUT /work-routes/:productId`.
- `orderlineplans` (C041 Э1, только data-core) — план позиции заказа: `{incomeId (unique), productId, origin product|manual, rev, parts[], steps[{_id, workTypeId, partRowId?, hours?, checked*, lineId?, note?, assigneeId?, plan?, startedAt?, finishedAt?}], productRevAtCopy, launchedAt?, deletedAt}`; создаётся при первом чтении из изделия, правка с `rev`, перенос в изделие — `POST /orderline-plans/:id/apply-to-product`. Снимок шага в `worktasks.route[]`: + `stepId`, `partName`, `hours`. Э3: `startedAt/finishedAt` — отметки «начал / закончил», из них считается факт (в плане — `fact{hours,perUnit}`, `leadDays`).
- `workhours` (C041 Э3, только data-core) — факт-часы шага: `{planId, incomeId, stepId, personId?, date 'ГГГГ-ММ-ДД', hours, source 'mark', createdAt, updatedAt}`. Пишется при отметке «закончил» (рабочие дни отрезка, `common/work-schedule.ts` `factSpan`); строки шага перезаписываются — повторы не двоят. Табель `payroll_timesheets` — отдельно для зарплаты, не дублируется. Индексы: unique `{stepId, date}`, `{personId, date}`, `{incomeId}`.
- `worktypes.hourlyRate` (₽/ч) — существующее поле CRM, для себестоимости работ (C041 Э3): если у сотрудника нет почасовой ставки (`persons.salaryKind/salaryRate`), берётся ставка вида работ (DECISIONS Q4). Правится в «Справочниках → Виды работ».

### Варианты КП по фирмам (C339)

В `offerprojecttemplates` идентификатор фирмы служит первичным ключом. Версия защищает общие настройки от перезаписи. В `offerprojects` хранятся состав, настройки выбранных фирм, согласования с автором и временем, номера и ссылки на созданные карточки. Снимки бланков хранятся с выпуском, двоичные части лежат в `offerprojectfiles`. Исходная карточка в `commercialoffers` несёт `offerProjectId`, копия наследует доступ через `sourceOfferProjectId`. У копии нет права выдавать себя за исходную карточку. Обычные КП без проекта работают по прежним правилам.

### `CommercialOffer` (Коммерческое предложение) — коллекция `commercialoffers`, модуль `modules/offers` (КП-1)

Только data-core (CRM-овские `quotations` не трогаем). `number` («КП-год-n»), `date`, `validUntil?`, `companyId` (наша компания), `customer` + `counterpartyId?`, `title?`, `status` (`draft|sent|accepted|paid|rejected|cancelled`), `items[]` {`productId?`, `productName`, `productSku?`, `description?`, `color?`, `size?`, `photoUrl?`, `quantity`, `unit`, `unitPrice?`, `total`}, `total`, `prepaymentPercent?`, `productionDays?`, `deliveryDays?`, `terms?`, `notes?`, `bg1Id?`/`bg2Id?`, `orderId?` (этап 2), `statusHistory[]` {status, at, by}, `deletedAt`.

Редактор сохраняет порядок и положение блоков в `layout`, ширину таблицы в `layout.tableWidthMm`, тип строки в `lineKind`, размеры фото и строки в `photoMm` и `rowMm`, явный разрыв страницы в `pageBreakBefore`. C209 добавляет до 12 свободных текстов в `layout.texts`: `{id,text,xMm?,gapMm?}`. Связанный элемент `text:<id>` хранит положение каждого текста среди остальных блоков. Все новые поля необязательны.

### `OfferBackground` (Фон КП) — коллекция `offerbackgrounds`

`name`, `page` (1 — первая страница, 2 — вторая и следующие), `file` (`/uploads/offers/<uuid>.png|jpg`), `isDefault`. Без записей действуют встроенные фоны `backend/assets/offers/`.

### `PassportLook` (Вид паспорта фирмы) — коллекция `passportlooks`

Только data-core (C076). Одна запись на нашу компанию: `companyId` (unique → `organizations`), `color?` (`#RRGGBB`), `coverFile?` / `pageFile?` (`/uploads/passport-look/…`), отступы мм `coverTop|Right|Bottom|Left` и `pageTop|Right|Bottom|Left` (пусто — поля как у паспорта без бланка). Нет картинок — PDF не меняется. Выданные паспорта пакетом не перепечатываются.

### `StockZone` (Склад-зона — справочник «Склады») — коллекция `stockzones`, модуль `modules/stock-zones` (WZ)

Только data-core (CRM не читает; физические склады `warehouses` не трогаем). `name`, `categoryIds[]` (→ `categories` type material; подкатегории входят сами), `includeMaterialIds[]` / `excludeMaterialIds[]` (→ `materials`: добавки и исключения поштучно), `isDefault` («Основной»: ещё и позиции без категории; один), `order`, `deletedAt`. Доступ роли = объединение складов (`Role.warehouseIds`); правила — `common/stock-scope.ts`, `docs/MAP.md` строка `stock-zones`.

### stock_catalog_name_reservations — сериализация имени каталога (2026-11-03)

Только DataCore. `_id: string` — постоянный нормализованный ключ имени; `revision: number` — счётчик конфликтующих транзакций. Это не ссылка на Material и не временный lock; TTL/soft-delete отсутствуют. После записи ключа stock-catalog проверяет реальные Material в той же транзакции. Существующие дубли не объединяются и не удаляются. Общая CRM-коллекция materials и её индексы не меняются. Модель скрыта из meta schema и админского списка таблиц.

### Дополнение МЦ-7 (12.11.2026)
В `products.materialsSpec` и снимке `productpassports.materialsSpec` строки дополнены необязательными `passportText`, `techText` (строки до 2000 символов). Необязательный `coatingTexts` содержит `{materialId,passportText?,techText?}` только для выбранных `coatingIds`. Один материал может иметь несколько разных формулировок. Без этих полей действует прежняя сборка. После «Взять из состава» текст фиксируется в таблице; выпущенный паспорт не читает живые тексты склада.

### C148 — источники описания конструкции и материалов

`materialsSpec.rows[].sourceRefs?` — необязательный массив до 100 источников. Каждый содержит `{kind, refId, name, code, lineId?, path:[{kind,refId,name,code,lineId?}]}`: kind — module/part/purchased/product/fastener/raw/material; id строками (24 hex), имя до 300, обозначение до 120 знаков; path — 1–10 исходных ссылок. Источник — ближайшая реальная деталь, иначе материал; путь ведёт от модуля до сырья. Это метаданные снимка, а не новые производственные ссылки. Старые строки без sourceRefs остаются ручными; partIds необязательны. Сохраняются ручные passportText/techText. Техническая печать без паспортного термина показывает исходное имя и обозначение.

`GET /showcase/:id/materials-spec/from-composition` сохраняет прежние unmatched/hinted (списки имён), добавляет `unmatchedSources:[{name,reason:"material-not-matched",sourceRefs}]`, `hintedSources:[{name,sourceRefs}]`. Нечёткое совпадение остаётся предложением, без записи до принятия. Показ modules рядом с compositionSheet определяется безопасным правилом C152 ниже; выпущенные снимки без marker сохраняют старую печать.

C152: при первом выпуске в одной транзакции фиксируется внутреннее `compositionPresentation: tree|both`; modules[] никогда не очищается. Draft GET/PDF вычисляют одну политику: tree только при точном полном multiset совпадении plain name+qty с верхними BOM-модулями; размеры, рисунки, дополнительные поля и различия дают both. Issued без marker сохраняет прежний вид. Явная правка modules новой редакцией пересчитывает marker, прежний хранит в revisions.data. Поле не входит в write DTO. Предложение разбивает больше 100 источников одного материала на несколько строк; больше 50 итоговых строк — адресная ошибка до успешного ответа, как и любое нарушение границ parser.

C324 · ПС-1.1: `products.passportDefaults.modules` сохраняет прежний формат C095 `[{name,qty,dims?,photoId?}]`. Новый `productpassports.shortModules:true` обозначает участие списка в печати short, в том числе когда зафиксировано `modules:[]`. Отсутствие признака сохраняет печать старых экземпляров. `printSnapshot.photoUrls` фиксирует использованные оригиналы рисунков, а записи `photos` с сохранённым источником защищены от физического удаления. Новые поля необязательны, массового обновления записей нет.

C148: `productpassports.manualText` допускает `name` — сознательное название отдельного экземпляра. Такой черновик сохраняет имя при синхронизации; новый черновик с собственным названием, отличным от модели, получает marker при создании. Обычное переданное имя каталога marker не получает. Выпущенные снимки не изменяются.

C148: при одиночной и общей печати приоритет у сохранённого `productpassports.name` и снимка текста; incomes.title больше не подменяет их в копии PDF (включая старые выпуски без manualText:name). Название позиции применяется при первоначальном создании.

## C158 — счета и дочерние факты оплат

`supplyinvoices.deliveryAmount` хранит итоговую стоимость услуги доставки в исходной валюте. Услуга входит в сумму документа и его обязательство. Платёж и прогноз распределяются по реальным строкам пропорционально их стоимости. При нулевой стоимости всех товаров доли равные. Количество, цены товаров и складские движения относятся только к товарным строкам.

Дополнительные реквизиты привязки — `supplyinvoices.extraFields[]` (нормализованный ключ, видимое название и текст) и индексированная область `extraFieldScope` (организация сотрудника либо личная область). API возвращает значения в полной карточке в пределах этой области. Черновик также получает названия, сохранённые в ней ранее, и два готовых варианта. Названия выводятся из сохранённых документов, поэтому отмена ввода не создаёт запись. Денежная «Доставка» хранится отдельно.

`supplyinvoices.attachmentReceipt` — скрытая квитанция привязки черновика к полученному счёту (UUID и отпечаток команды), нужна для безопасного повтора после потери ответа.

`supplyinvoices`: прежние номер/дата/поставщик/наша компания/строки и рублёвая amount; добавлены исходная валюта, основание пересчёта, НДС документа/строк и paymentAccountingVersion. Source-метаданные строк принадлежат счёту, общая CRM-схема supplyrequests ими не расширяется.

`supplyinvoicepayments` — дочерние факты existing supplyinvoices, не второй реестр expenses: invoiceId/clientUid/requestHash, date факта, amount RUB, sourceAmount погашения, payerCompanyId, подтверждения, автор/время ввода, allocations со снимками статей/объектов и сумм, state active/voided и причина/автор сторно. Индекс invoiceId+clientUid уникален; повтор и сторно не создают второй расход.

paidAmount/sourcePaidAmount/sourceBalance/balanceDue/paymentState — серверные агрегаты. Для валюты рублёвый факт не вычитается из исходного обязательства. Маркер новой истории исключает старые snapshot/paid-заявки глобально до фильтра периода/компании и сохраняется после сторно. Полный контракт и правила перехода старых данных — docs/crew/C158-supply-financial-fields/CONTRACT.md.


## C155 — новые упрощённые паспорта (19.11.2026)

- `productpassports.presentationVersion?:1` и `variant?:short|full` задаются вместе только новому экземпляру. Без default/массового заполнения старых записей. `creationScopeKey?` — скрытый внутренний ключ повтора (`single/<actor>/<uuid>` или `line/<incomeId>`), один unique sparse индекс `creationScopeKey_1`; старые записи ключа не получают.
- `products.passportDefaults.simpleDescription` — ручная `{text,partIds}` либо автоматическая `{mode:"parts",partIds}` (C161 ниже); при отсутствии используется применимый словарный текст. Выбор ветки хранится в `textChoices`, частичная правка шаблона — CAS `{changes,expected}`. Отдельной коллекции шаблона изделия не создаётся.
- `dict_values`/`passportPhrases` для `section:simple-description` дополнен ссылками `kindIds`, `partIds`; применимость по существующим группам/признакам. Части — `passportParts`, не производственный BOM. Определения критериев — существующие `productFacets`, ответы — `facetValueIds`/умолчания соответствующего источника.
- Выданный экземпляр фиксирует `textSnapshot`/`printSnapshot`; новая явная редакция сохраняет прежние источники в истории, номер не меняет. Унаследованные тексты шаблона отделены от собственного `manualText` экземпляра. Старые документы в новом UI читаются без записи (`readOnly=1`). Точный контракт — `crew/C155-passport-owner-queue/CONTRACT.md`.

## C162 — дерево финансовых статей и классификация фактов

`expensearticles` остаётся одной коллекцией: `type:income|expense`, `parentId`, `nodeKind:group|article`, `selectable`, `sortOrder`, `archivedAt`, `version`; прежние IDs/name/categoryIds/code сохраняются. Legacy без type проецируется как expense. Корень только группа; максимум32уровня/10000узлов, циклы и несовместимые типы родителей запрещены. Единый transactional writer использует ревизию counter и referenceGuard; rename/reparent не меняет ID, суммы и число фактов.

`classificationOriginal`, `classificationOverride`, `classificationVersion`, `classificationHistory` задают исходный/исправленный аналитический разрез и историю. В разрезе articleId/salesOrderId/costCenter/costObject; original snapshot и before/after истории сохраняют ID. Хранение: корень Expense; элементы Income.payments; Income.legacyPaymentMetadata у synthetic; allocations[] SupplyInvoicePayment; legacyClassifications[requestId] SupplyInvoice. `effective` вычисляется reader, отдельного поля effectiveArticleId нет. Денежные дата/сумма/тип/плательщик/валюта аналитическим PATCH не изменяются.

Доходные части имеют серверный стабильный paymentId и снимок компании. Подготовка старой истории добавляет только метаданные по плану/версии/хэшу/UID, отдельный receipt/mapping обеспечивает повтор; GET ничего не записывает. Перенос legacy-классификации в новую историю счёта идёт в той же транзакции с originOperationId и без второго факта. Использование статей учитывает исходные, исправленные и исторические ссылки даже после reset; архив не скрывает деньги.

Canonical API/файлы — MAP.md; точные проверки/совместимость — crew/C162-money-articles-structure/CONTRACT.md. План183статей не является исполненной миграцией.


## C161 — описание из частей (19.11.2026)

`simpleDescription` в `products.passportDefaults` и собственном `productpassports` — совместимый union: `{mode:'parts',partIds:ObjectId[]}` либо прежнее `{text:string,partIds:ObjectId[],mode?:'manual'}`. Отсутствие mode сохраняет прежнюю ручную семантику. Режим parts хранит только выбранные ссылки/порядок; готовая строка вычисляется из текущих живых `passportParts` для шаблона/нового выпуска. Source.kind='parts', source.text и optional invalidPartIds входят в проекцию. CAS всего собственного значения прежний. У issued/annulled v1/parts чтение использует сохранённые textSnapshot/printSnapshot, явный POSTsnapshot возвращает409 до чтения словаря/записи. Миграций, новых коллекций и измененийBOM нет. Подробности — C161/CONTRACT.md.


C163: GET шаблона паспорта возвращает `product.facetValueIds` (собственное значение массива или null). PATCH `changes/expected.facetValueIds` пишет поле `products.facetValueIds` одним CAS с изменениями defaults; null удаляет поле, [] хранит пустой ответ. Производные элементы рассчитываются при чтении и не записывают ручные defaults. Схема БД не меняется.

### C166 — app_control_state / switch (в работе)

В существующем документе `_id:switch` добавляются scheduleConfig (revision/timezone/data/code/savedAt), scheduleRuntime (data/code: slot/runKey/attempt/result/nextRetryAt) и domain (owner/homeHealthy/officeHealthy/checkedAt). Это настройки HA, не бизнес-справочники. При копировании на запасной согласованная конфигурация переносится, его локальный runtime сохраняется отдельно; job не является переносимой рабочей историей. Истина полей — control/switch/*.ts, контракт в crew/C166-server-schedules/TZ.md.
### C164 — исходные комплекты клиентских договоров и КП (20.11.2026)

Расширяются существующие salesorders/incomes/commercialoffers; новые коллекции не добавляются. Legacy без legal сохраняет прежнюю семантику, массовая миграция не нужна.

- SalesOrder: counterpartyId→organizations; legal(typed source snapshots сторон/НДС/сумм, оригиналы/исходящие счета/редакции/плановые этапы/уточнения), legalVersion, legalHistory/receipts, intakeUid/key/hash. Явный write-only productionAssignment:unassigned сохраняет договор без productionNo и без резервирования счётчика; позже существующий assign группирует несколько договоров.
- LegalDocument: uid/kind/номер/дата/revision/fileId→photos/sourceSHA/сумма/валюта/НДС/lineRefs, server at/by; новые редакции append с supersedesUid, прежний файл/снимок не заменяется. Исходящий счёт описывает то же обязательство, не второй Income/платёж.
- ReviewIssue: allowlisted field/label/reason/state/documentUid/responsibleId→persons/resolution/server resolvedAt/by. Неизвестное поле пустое, state unknown не false/0; менеджер дополняет позже.
- PaymentStage: процент/сумма/event/offsetDays/dayType/eventDate/dueDate/evidence; отдельно от Income.payments. Неизвестное событие не создаёт дату/просрочку, юридический draft исключён из предполагаемого долга, реальные платежи сохраняются в отчёте.
- Income: sourceUid (unique только для новых источников), matchingMode:manual и immutable sourceLine(documentUid,rowKey,исходный текст/qty/unit/unitPrice/lineAmount/габариты/артикул). ProductId может отсутствовать, ручная связь не переписывает источник и не запускает проектирование.
- CommercialOffer: legal/версии/intake как выше; исходный date отдельно от createdAt, sourceNumber может отсутствовать. Строки sourceRowKey/sourceLine/scopeState/exclusionReason/подтверждение/неизвестная дата события. total исходного состава отдельно от agreedTotal включённых строк; orderId связывает существующий договор без автосоздания и принятия всего КП.

Шесть новых partial unique индексов: salesorders(intakeUid,intakeKey),commercialoffers(intakeUid,intakeKey),incomes(orderId,sourceLine.documentUid,sourceLine.rowKey) и incomes(sourceUid). Только новые строки с заданными источниками участвуют; совместимость индексов проверяется до intake. NoMoney не получает вложенные суммы/историю/ссылки на финансовые PDF. Точный публичный контракт — C164/CONTRACT.md и сгенерированная OpenAPI после QA.

## Источник паспорта позиции заказа (C170)

`incomes.passportSelection` — необязательный embedded-объект: mode site|attachment, revision, attachmentId/generation, productIdAtSelection, confirmed/changed/invalidated audit. Нет поля — site/rev0. `passportEpoch` и `salesorders.passportGuard` — служебные барьеры транзакций, финансовую version не заменяют. Новый/копируемый Income выбор не наследует.

`productattachments.selectionGeneration` инвалидирует старый выбор при удалении/восстановлении; purge использует token/generation и bounded lease/reconcile. Доступность подтверждается физическим файлом, не ticket. Выпущенные `productpassports` и их снимки сохраняются независимо от текущего источника позиции. Точный контракт и проекции: [C170/API-CONTRACT.md](crew/C170-attached-passport-readiness/API-CONTRACT.md).

### C169 — служебные ключи импорта без backfill

`photos`: необязательные скрытые `intakeUid`, `intakeAccount`; оригинальный `sha256`, существующая защита `sourceProtected`. Unique sparse `c169_photo_intake_uid` на intakeUid сохраняет ключ и для удалённого оригинала. Публикация байтов не перезаписывает существующий файл, read receipt сверяет реальный SHA.

`supplyinvoices` (только data-core): необязательные скрытые `intakeUid`, `intakeBusinessKey`, `intakeSourceSha256`, `intakePayloadHash`, `intakeLines:[{requestId,rowKey}]`. Первые три защищены отдельными sparse unique индексами `c169_supply_invoice_uid/business/sha`. Связи строк — существующий `supplyrequests.invoiceId`; новые поля общей CRM-схемы заявок не добавлены. `fileIds_1` sparse ускоряет поиск исходников. Отсутствие служебного индекса блокирует новый импорт 503 до мутации; старые операции продолжают прежний контракт. [Правила и проверки](crew/C169-local-document-intake/SUPPLIER-IMPORT.md).

### Передачи паспортов (C197)

`passporthandovers` — неизменяемый журнал ведомостей по договору. `orderId`, `actorId` и `actorName`, `recipient`, `handedOn`, `clientUid`, `fingerprint`, `rows` с номерами, редакциями и идентификаторами выбранных файлов, `createdAt`. `selectionHash` сверяет явный выбор при повторе; у прежних полных ведомостей этого поля нет. Уникальный ключ `{orderId,clientUid}`. Покрытие считается по позиции и точной версии документа среди всех ведомостей. Служебная коллекция доступна через паспортный реестр; админские сырые операции и `/meta/schema` её не раскрывают.

**Личный рабочий стол (C218).** Поле `users.privateDesk` содержит версию, упорядоченные ссылки `{of,id,lane}` и личные задачи со сроками. Чтение и сохранение доступны владельцу через `/api/auth/me/desk`. В профиль и в общий просмотр коллекции содержимое поля не попадает.
