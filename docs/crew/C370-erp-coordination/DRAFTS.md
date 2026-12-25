# Черновики и пересечения

Срез архива 25.12 в 13:31 и origin/main b8c96046. В реестре 72 пути, 20 строк изменений с дополнительной копией. Три дерева dc-request-rail-release-20261203, data-core-c296-release и data-core-c297-c298 показывают 7 444, 7 610 и 7 610 удалений. Категория Г, исключены из переноса. Остальные 17 пакетов и stash сверены ниже. А — основная функция представлена, Б — кандидат, В — историческое свидетельство, Г — требуется сравнение. Для бинарных изображений решение касается только их роли в переносе.

Для дополнительных файлов проверено полное содержимое с нормализацией CRLF. Для патчей проверено присутствие значимых добавленных строк и отсутствие удалённых. Это фильтр для ручного сравнения, совпадение строк не проверяет порядок и поведение. Функции взяты из заголовков фрагментов при наличии. Ни один патч не применён.

## 1 · c284-invoice-automation

Г · OCR и сохранение XLSX. Сверить проверку исходника, права администратора и intake.

сравнить — 23, отдельный — 16

| Путь | Результат | Функции |
|---|---|---|
| backend/src/modules/admin/collections-admin.controller.ts | сравнить | restrictedCollectionReadReason |
| backend/src/modules/supply/supply-invoice-intake-values.ts | сравнить | prepareInvoiceIntake |
| backend/src/modules/supply/supply-invoice-intake.service.ts | сравнить | — |
| backend/src/modules/supply/supply-invoice.service.ts | сравнить | — |
| backend/src/modules/supply/supply.module.ts | сравнить | — |
| docs/CONNECT.md | сравнить | — |
| docs/MAP.md | сравнить | — |
| docs/data-model.md | сравнить | — |
| docs/openapi.json | сравнить | — |
| pult/document-intake.mjs | сравнить | createDocumentIntake |
| pult/test/document-intake.test.mjs | сравнить | test |
| pult/test/ui-document-intake-xlsx.fixture.mjs | сравнить | — |
| pult/test/ui-document-intake.fixture.mjs | сравнить | — |
| pult/test/ui-document-routing.fixture.mjs | сравнить | — |
| pult/ui/document-intake.js | сравнить | createIntakeView |
| pult/ui/style.css | сравнить | — |
| tools/document-intake/analysis.mjs | сравнить | validate,addMaxNotes,reviewStatus,lookAtPages,analyze |
| tools/document-intake/analysis.test.mjs | сравнить | test |
| tools/document-intake/api.mjs | сравнить | connectApi |
| tools/document-intake/customer-creation.test.mjs | сравнить | test |
| tools/document-intake/delivery.mjs | сравнить | lockedBatch,prepareBatch,sendBatch |
| tools/document-intake/index.mjs | сравнить | — |
| tools/document-intake/xlsx.test.mjs | сравнить | test |
| pult/test/ui-invoice-automation.fixture.mjs | отдельный | — |
| docs/crew/C284-document-routing/HERMES-INVOICE.md | отдельный | — |
| docs/crew/C284-document-routing/PLAN-INVOICE-TRANSFER.md | отдельный | — |
| docs/crew/C284-document-routing/REPORT-INVOICE-AUTOMATION.md | отдельный | — |
| docs/crew/C284-document-routing/TEST-LOG-INVOICE-AUTOMATION.md | отдельный | — |
| docs/crew/C284-document-routing/TEST-LOG-INVOICE-XLSX-ORIGINAL.md | отдельный | — |
| docs/crew/C284-document-routing/TZ-INVOICE-AUTOMATION.md | отдельный | — |
| docs/crew/C284-document-routing/TZ-INVOICE-XLSX-ORIGINAL.md | отдельный | — |
| docs/crew/C284-document-routing/UI-REVIEW-INVOICE-AUTOMATION.md | отдельный | — |
| backend/test/e2e/c284-invoice-xlsx-original.e2e-spec.ts | отдельный | — |
| backend/test/setup/c284-invoice-xlsx-original.fixture.mjs | отдельный | — |
| backend/src/modules/supply/invoice-xlsx-original-parser.spec.ts | отдельный | — |
| backend/src/modules/supply/invoice-xlsx-original-parser.ts | отдельный | — |
| backend/src/modules/supply/supply-invoice-xlsx-original.controller.ts | отдельный | — |
| backend/src/modules/supply/supply-invoice-xlsx-original.schema.ts | отдельный | — |
| backend/src/modules/supply/supply-invoice-xlsx-original.service.ts | отдельный | — |

## 2 · c284-invoice-integration

Г · Второй вариант C284. Не суммировать с 1. Проверять повтор, суммы и исходный XLSX.

сравнить — 26, отдельный — 18, идентичен — 1

| Путь | Результат | Функции |
|---|---|---|
| backend/src/modules/admin/collections-admin.controller.ts | сравнить | restrictedCollectionReadReason |
| backend/src/modules/supply/supply-invoice-intake-values.ts | сравнить | prepareInvoiceIntake |
| backend/src/modules/supply/supply-invoice-intake.service.ts | сравнить | — |
| backend/src/modules/supply/supply-invoice.service.ts | сравнить | — |
| backend/src/modules/supply/supply.module.ts | сравнить | — |
| docs/CONNECT.md | сравнить | — |
| docs/MAP.md | сравнить | — |
| docs/QUESTIONS.md | сравнить | — |
| docs/data-model.md | сравнить | — |
| docs/openapi.json | сравнить | — |
| pult/document-intake.mjs | сравнить | createDocumentIntake |
| pult/test/document-intake.test.mjs | сравнить | test |
| pult/test/ui-document-intake-xlsx.fixture.mjs | сравнить | — |
| pult/test/ui-document-intake.fixture.mjs | сравнить | — |
| pult/test/ui-document-routing.fixture.mjs | сравнить | — |
| pult/todo.json | сравнить | — |
| pult/ui/document-intake.js | сравнить | createIntakeView |
| pult/ui/style.css | сравнить | — |
| tools/atlas-code-reviewed.json | сравнить | — |
| tools/document-intake/analysis.mjs | сравнить | validate,addMaxNotes,reviewStatus,lookAtPages,analyze |
| tools/document-intake/analysis.test.mjs | сравнить | test |
| tools/document-intake/api.mjs | сравнить | connectApi |
| tools/document-intake/customer-creation.test.mjs | сравнить | test |
| tools/document-intake/delivery.mjs | сравнить | lockedBatch,prepareBatch,sendBatch |
| tools/document-intake/index.mjs | сравнить | — |
| tools/document-intake/xlsx.test.mjs | сравнить | test |
| pult/test/ui-invoice-automation.fixture.mjs | отдельный | — |
| pult/test/ui-invoice-xlsx-conflicts.fixture.mjs | отдельный | — |
| docs/crew/C284-document-routing/HERMES-INVOICE.md | отдельный | — |
| docs/crew/C284-document-routing/PILOT-LABEL-TEMPLATE.md | отдельный | — |
| docs/crew/C284-document-routing/REPORT-INVOICE-AUTOMATION.md | отдельный | — |
| docs/crew/C284-document-routing/REPORT-INVOICE-INTEGRATION.md | отдельный | — |
| docs/crew/C284-document-routing/TEST-LOG-INVOICE-AUTOMATION.md | отдельный | — |
| docs/crew/C284-document-routing/TEST-LOG-INVOICE-XLSX-ORIGINAL.md | отдельный | — |
| docs/crew/C284-document-routing/TZ-INVOICE-AUTOMATION.md | отдельный | — |
| docs/crew/C284-document-routing/TZ-INVOICE-XLSX-ORIGINAL.md | отдельный | — |
| docs/crew/C284-document-routing/TZ-PILOT-INPUT.md | идентичен | — |
| docs/crew/C284-document-routing/UI-REVIEW-INVOICE-AUTOMATION.md | отдельный | — |
| backend/test/e2e/c284-invoice-xlsx-original.e2e-spec.ts | отдельный | — |
| backend/test/setup/c284-invoice-xlsx-original.fixture.mjs | отдельный | — |
| backend/src/modules/supply/invoice-xlsx-original-parser.spec.ts | отдельный | — |
| backend/src/modules/supply/invoice-xlsx-original-parser.ts | отдельный | — |
| backend/src/modules/supply/supply-invoice-xlsx-original.controller.ts | отдельный | — |
| backend/src/modules/supply/supply-invoice-xlsx-original.schema.ts | отдельный | — |
| backend/src/modules/supply/supply-invoice-xlsx-original.service.ts | отдельный | — |

## 3 · c287-basket-outcome

А · Сравнить только расхождения справки корзины и отметок атласа.

сравнить — 3, совпали строки — 4, идентичен — 5

| Путь | Результат | Функции |
|---|---|---|
| backend/pwa/sections/atlas-data.js | сравнить | — |
| backend/pwa/sections/help-guide-data.js | сравнить | — |
| backend/pwa/sections/request-cart-section.js | совпали строки | requestCartSection |
| backend/pwa/ui/kit/card.js | совпали строки | openCard |
| backend/pwa/ui/kit/form-errors.js | совпали строки | compareWriteFields,sameWriteBody,handleWriteOutcome |
| docs/PRODUCT.md | совпали строки | — |
| tools/atlas-code-reviewed.json | сравнить | — |
| docs/crew/C287-pre-release-readiness/evidence/basket-outcome-ui.md | идентичен | — |
| docs/crew/C287-pre-release-readiness/evidence/basket-outcome.md | идентичен | — |
| backend/pwa/sections/c287-basket-outcome-browser.test.mjs | идентичен | — |
| backend/pwa/sections/request-basket-outcome.js | идентичен | — |
| backend/pwa/sections/request-basket-outcome.test.mjs | идентичен | — |

## 4 · c287-git-isolation

А · Изоляция Git. Сохранить более новые тесты плана и ночной проверки.

совпали строки — 10, сравнить — 2, идентичен — 2

| Путь | Результат | Функции |
|---|---|---|
| backend/scripts/review-scope.test.mjs | совпали строки | fixture |
| docs/roles/README.md | совпали строки | — |
| pult/test/area-status-git.fixture.mjs | совпали строки | areaStatusFixture |
| pult/test/area-status.test.mjs | совпали строки | — |
| pult/test/project-plan.test.mjs | сравнить | test |
| pult/test/ui-area-status.fixture.mjs | совпали строки | — |
| tools/atlas-code.test.mjs | совпали строки | test |
| tools/codex-handoff.test.mjs | совпали строки | fixture,test |
| tools/commit-msg.test.mjs | совпали строки | — |
| tools/dc.test.mjs | совпали строки | test |
| tools/instruction-mirrors.test.mjs | совпали строки | fixture,test |
| tools/night.test.mjs | сравнить | test |
| tools/test-support/git-fixture.mjs | идентичен | — |
| docs/crew/C287-pre-release-readiness/evidence/git-isolation.md | идентичен | — |

## 5 · c287-pull-reliability

А · Отличается описание pull. Повторить тест на разрыв соединения.

совпали строки — 2, отличается — 1, идентичен — 1

| Путь | Результат | Функции |
|---|---|---|
| deploy/backup-pull/README.md | совпали строки | — |
| deploy/backup-pull/pull-backup.ps1 | совпали строки | — |
| docs/crew/C287-pre-release-readiness/evidence/pull-reliability.md | отличается | — |
| deploy/backup-pull/pull-backup.test.ps1 | идентичен | — |

## 6 · c287-response-body

Г · Общий api.js и формы. Проверить чтение тела ответа ровно один раз и обработку пустого ответа.

сравнить — 5, совпали строки — 8, идентичен — 4, отличается — 1

| Путь | Результат | Функции |
|---|---|---|
| backend/pwa/core/api.js | сравнить | resetRequestScope,setConfirmToken,refreshAccess,recoverSession,guardViewAsWrite,trackLoad, |
| backend/pwa/core/write-retry.js | совпали строки | newKey |
| backend/pwa/sections/atlas-data.js | сравнить | — |
| backend/pwa/sections/help-guide-data.js | совпали строки | — |
| backend/pwa/sections/requests.js | совпали строки | — |
| backend/pwa/ui/kit/card.js | сравнить | openCard |
| backend/pwa/ui/kit/card.test.mjs | совпали строки | fixture |
| backend/pwa/ui/kit/errors.js | совпали строки | isFailure |
| backend/pwa/ui/kit/form-errors.js | сравнить | showCardSaveError |
| backend/pwa/ui/kit/form.js | совпали строки | setOpen |
| docs/ARCHITECTURE.md | совпали строки | — |
| docs/roles/maps/frontend.md | совпали строки | — |
| tools/atlas-code-reviewed.json | сравнить | — |
| docs/crew/C287-pre-release-readiness/TZ-RESPONSE-BODY.md | идентичен | — |
| docs/crew/C287-pre-release-readiness/evidence/response-body-ui.md | идентичен | — |
| docs/crew/C287-pre-release-readiness/evidence/response-body.md | отличается | — |
| backend/pwa/core/api-response-body-browser.test.mjs | идентичен | — |
| backend/pwa/ui/kit/c287-response-body-browser.test.mjs | идентичен | — |

## 7 · c309-basket-collect

А · Сбор корзины. Сверить справку и восстановление выбора.

сравнить — 7, совпали строки — 7, идентичен — 9

| Путь | Результат | Функции |
|---|---|---|
| backend/pwa/sections/atlas-data.js | сравнить | — |
| backend/pwa/sections/c280-request-cart-browser.test.mjs | сравнить | fixture,test |
| backend/pwa/sections/help-guide-data.js | сравнить | — |
| backend/pwa/sections/request-basket-moves.js | совпали строки | moveBasketRequests |
| backend/pwa/sections/request-basket-order-card.js | совпали строки | attachInvoice,basketOrderGroup |
| backend/pwa/sections/request-bulk.js | совпали строки | — |
| backend/pwa/sections/request-bulk.test.mjs | совпали строки | selection |
| backend/pwa/sections/requests.js | сравнить | — |
| backend/src/modules/supply/basket-order-origin.ts | сравнить | requestReturnBlocker |
| backend/src/modules/supply/supply-basket-links.service.ts | сравнить | — |
| backend/src/modules/supply/supply-invoice.service.ts | совпали строки | — |
| backend/test/e2e/c307-basket-detach-return.e2e-spec.ts | совпали строки | describe |
| docs/PRODUCT.md | совпали строки | — |
| tools/atlas-code-reviewed.json | сравнить | — |
| docs/crew/C309-requests-screen-audit/BASKET-COLLECT-DESIGN.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/BASKET-COLLECT-TZ.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/ISSUED-RETURN-ARCH.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/ISSUED-RETURN-TZ.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/collect-existing-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/collect-new-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/collect-new-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/collect-return-blocked-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/collect-return-issued-dark.png | идентичен | — |

## 8 · c309-canonical-material

Г · Сопоставление сырья. Проверить точный ID, размер и два одинаковых названия.

совпали строки — 13, сравнить — 13, идентичен — 10, отличается — 8

| Путь | Результат | Функции |
|---|---|---|
| backend/pwa/main.js | совпали строки | render |
| backend/pwa/sections/atlas-data.js | сравнить | — |
| backend/pwa/sections/atlas-stock.js | сравнить | — |
| backend/pwa/sections/c280-request-cart-browser.test.mjs | совпали строки | — |
| backend/pwa/sections/help-guide-data.js | сравнить | — |
| backend/pwa/sections/invoice.js | совпали строки | buildInvoiceForm |
| backend/pwa/sections/request-catalog-position.js | сравнить | catalogCreatePosition |
| backend/pwa/sections/request-facts.js | совпали строки | — |
| backend/pwa/sections/request-fill.js | совпали строки | wireFill |
| backend/pwa/sections/requests.js | совпали строки | — |
| backend/pwa/sections/stock-card.js | сравнить | — |
| backend/pwa/sections/supplier-catalog-actions.js | сравнить | removeOffer |
| backend/pwa/sections/supplier-catalog-card.js | совпали строки | offerFields,isMaterial |
| backend/pwa/sections/supplier-catalog.js | совпали строки | orderRows |
| backend/pwa/ui/kit/form.js | совпали строки | buildForm |
| backend/src/modules/supply/dto-catalog.ts | совпали строки | — |
| backend/src/modules/supply/supplier-catalog.service.ts | сравнить | materialRow |
| backend/src/modules/supply/supplier-item.schema.ts | совпали строки | — |
| backend/src/modules/supply/supply.controller.ts | сравнить | — |
| backend/src/modules/supply/supply.service.ts | сравнить | — |
| docs/MAP.md | совпали строки | — |
| docs/PRODUCT.md | совпали строки | — |
| docs/roles/maps/analyst.md | сравнить | — |
| docs/roles/maps/frontend.md | сравнить | — |
| docs/roles/maps/qa.md | сравнить | — |
| starozhil/PLAN.md | сравнить | — |
| docs/crew/C309-canonical-material/ARCH-AUDIT.md | идентичен | — |
| docs/crew/C309-canonical-material/ARCH-REVIEW.md | отличается | — |
| docs/crew/C309-canonical-material/BACKEND-REPORT.md | отличается | — |
| docs/crew/C309-canonical-material/DATA-EVIDENCE.md | идентичен | — |
| docs/crew/C309-canonical-material/MODEL-AUDIT.md | идентичен | — |
| docs/crew/C309-canonical-material/NOMENCLATURE-DATA-AUDIT.md | идентичен | — |
| docs/crew/C309-canonical-material/QA-REPORT.md | отличается | — |
| docs/crew/C309-canonical-material/TZ.md | идентичен | — |
| docs/crew/C309-canonical-material/UI-REVIEW.md | идентичен | — |
| docs/crew/C309-canonical-material/evidence/material-dark.png | идентичен | — |
| docs/crew/C309-canonical-material/evidence/material-light.png | идентичен | — |
| backend/test/e2e/canonical-material.e2e-spec.ts | отличается | — |
| backend/src/modules/supply/product-url.ts | идентичен | — |
| backend/pwa/sections/c309-material-ui.test.mjs | отличается | — |
| backend/pwa/sections/material-card-link.js | отличается | — |
| backend/pwa/sections/material-card-sources.js | отличается | — |
| backend/pwa/sections/product-link.js | отличается | — |
| backend/pwa/sections/supplier-offer-form.js | идентичен | — |

## 9 · c309-cart-catalog-path

Г · Выбор артикула из корзины. Сравнить возврат и сохранение выбора.

сравнить — 5, совпали строки — 3

| Путь | Результат | Функции |
|---|---|---|
| backend/pwa/sections/c309-linked-article-browser.test.mjs | сравнить | — |
| backend/pwa/sections/request-cart-layout.js | совпали строки | cartToolbar,cartPickerSummary |
| backend/pwa/sections/request-cart-selection.js | совпали строки | catalogSelection |
| backend/pwa/sections/request-cart.js | сравнить | makeForm |
| backend/pwa/sections/request-catalog-position.js | сравнить | catalogPositionActions |
| backend/pwa/sections/request-catalog-search.js | сравнить | — |
| backend/src/modules/stock/stock-search.service.ts | сравнить | — |
| docs/crew/C309-cart-catalog-path/TZ.md | совпали строки | — |

## 10 · c309-stock-colors-release

Г · Сравнить со следующим вариантом на цвете и размере.

сравнить — 27, отдельный — 5

| Путь | Результат | Функции |
|---|---|---|
| backend/pwa/sections/atlas-stock.js | сравнить | — |
| backend/pwa/sections/c280-request-cart-browser.test.mjs | сравнить | test |
| backend/pwa/sections/help-guide-data.js | сравнить | — |
| backend/pwa/sections/stock-copy.test.mjs | сравнить | test |
| backend/pwa/sections/stock-create-fields.js | сравнить | — |
| backend/pwa/sections/stock.js | сравнить | — |
| backend/src/modules/color-reference/color-reference.service.ts | сравнить | — |
| backend/src/modules/stock/dto.ts | сравнить | — |
| backend/src/modules/stock/stock-catalog.service.ts | сравнить | — |
| backend/src/modules/stock/stock-search.service.ts | сравнить | — |
| backend/src/modules/stock/stock.controller.ts | сравнить | — |
| backend/src/modules/stock/stock.service.ts | сравнить | — |
| backend/src/modules/stock/stock.types.ts | сравнить | — |
| backend/test/e2e/c309-stock-material-colors.e2e-spec.ts | сравнить | — |
| docs/DESIGN.md | сравнить | — |
| docs/PRODUCT.md | сравнить | — |
| docs/crew/C309-stock-material-form/BACKEND-REPORT.md | сравнить | — |
| docs/crew/C309-stock-material-form/TZ.md | сравнить | — |
| docs/crew/C309-stock-material-form/UI-REVIEW.md | сравнить | — |
| docs/crew/C309-stock-material-form/evidence/material-colors-create-dark.png | сравнить | — |
| docs/crew/C309-stock-material-form/evidence/material-colors-edit-light.png | сравнить | — |
| docs/openapi.json | сравнить | — |
| docs/roles/maps/architect.md | сравнить | — |
| docs/roles/maps/designer.md | сравнить | — |
| docs/roles/maps/frontend.md | сравнить | — |
| starozhil/PLAN.md | сравнить | — |
| tools/atlas-code-reviewed.json | сравнить | — |
| docs/crew/C309-stock-material-form/ARCH-REVIEW.md | отдельный | — |
| docs/crew/C309-stock-material-form/RELEASE-DESIGN.md | отдельный | — |
| docs/crew/C309-stock-material-form/evidence/color-open-dark.png | отдельный | — |
| docs/crew/C309-stock-material-form/evidence/color-open-light.png | отдельный | — |
| backend/src/common/catalog/color-reference-list.ts | отдельный | — |

## 11 · c309-stock-material-form

Г · Другая версия формы сырья. Не заменять текущую форму целиком.

сравнить — 21

| Путь | Результат | Функции |
|---|---|---|
| backend/pwa/sections/atlas-stock.js | сравнить | — |
| backend/pwa/sections/c280-request-cart-browser.test.mjs | сравнить | test |
| backend/pwa/sections/help-guide-data.js | сравнить | — |
| backend/pwa/sections/stock-copy.test.mjs | сравнить | test |
| backend/pwa/sections/stock-create-fields.js | сравнить | — |
| backend/pwa/sections/stock.js | сравнить | — |
| backend/src/modules/stock/dto.ts | сравнить | — |
| backend/src/modules/stock/stock-catalog.service.ts | сравнить | — |
| backend/src/modules/stock/stock-search.service.ts | сравнить | — |
| backend/src/modules/stock/stock.types.ts | сравнить | — |
| backend/test/e2e/c309-stock-material-colors.e2e-spec.ts | сравнить | — |
| docs/DESIGN.md | сравнить | — |
| docs/PRODUCT.md | сравнить | — |
| docs/crew/C309-stock-material-form/BACKEND-REPORT.md | сравнить | — |
| docs/crew/C309-stock-material-form/TZ.md | сравнить | — |
| docs/crew/C309-stock-material-form/UI-REVIEW.md | сравнить | — |
| docs/crew/C309-stock-material-form/evidence/material-colors-create-dark.png | сравнить | — |
| docs/crew/C309-stock-material-form/evidence/material-colors-edit-light.png | сравнить | — |
| docs/roles/maps/frontend.md | сравнить | — |
| starozhil/PLAN.md | сравнить | — |
| tools/atlas-code-reviewed.json | сравнить | — |

## 12 · c309-supplier-prices-filter

Б · Фильтр цен. Тест нуля, пустой цены и роли без денег.

сравнить — 2, совпали строки — 2, отличается — 1, идентичен — 2

| Путь | Результат | Функции |
|---|---|---|
| backend/src/modules/supply/supplier-catalog.service.ts | сравнить | materialRow |
| backend/test/e2e/supplier-catalog-ux.e2e-spec.ts | совпали строки | describe |
| docs/PRODUCT.md | совпали строки | — |
| tools/atlas-code-reviewed.json | сравнить | — |
| docs/crew/C309-supplier-prices-filter/ARCH-REVIEW.md | отличается | — |
| docs/crew/C309-supplier-prices-filter/AUDIT.md | идентичен | — |
| docs/crew/C309-supplier-prices-filter/TZ.md | идентичен | — |

## 13 · c332-upload-receive

Г · Получение архива и блокировка переключения. Сравнить с текущим C332 по повторному запуску.

сравнить — 2, идентичен — 1

| Путь | Результат | Функции |
|---|---|---|
| deploy/ha/switch/switch-watch.sh | сравнить | run_step,finish_switched,do_switch,do_refresh |
| tools/test/ha-bridge.sh | сравнить | reset_receipt_case |
| deploy/ha/switch/transfer-uploads.cjs | идентичен | — |

## 14 · scratch

В · Только скриншот счёта. Название каталога не доказывает изменения паспорта.

сравнить — 1

| Путь | Результат | Функции |
|---|---|---|
| docs/crew/C296-invoice-amount-grid/invoice-amounts-long-narrow.png | сравнить | — |

## 15 · scratch

Г · Смешаны приёмка и C306. Отдельно проверить упаковку, габариты и конфликт версий.

сравнить — 57, совпали строки — 49, идентичен — 171, отдельный — 22, отличается — 31

| Путь | Результат | Функции |
|---|---|---|
| backend/pwa/core/api.js | сравнить | trackLoad |
| backend/pwa/index.html | совпали строки | — |
| backend/pwa/sections/atlas-data.js | сравнить | — |
| backend/pwa/sections/c275-supply-fields.test.mjs | совпали строки | test |
| backend/pwa/sections/c280-request-cart-browser.test.mjs | сравнить | fixture,enter,sheetFrom,test |
| backend/pwa/sections/c291-invoice-supplier-xlsx.test.mjs | сравнить | test |
| backend/pwa/sections/c291-invoice-workspace-ui.test.mjs | совпали строки | modules |
| backend/pwa/sections/help-guide-data.js | сравнить | — |
| backend/pwa/sections/invoice-workspace-api.js | совпали строки | writeInvoice |
| backend/pwa/sections/invoice-workspace-forms.js | совпали строки | buildAddForm |
| backend/pwa/sections/invoice-workspace-meta.js | совпали строки | deliveryBlock |
| backend/pwa/sections/invoice-workspace-receipt.js | совпали строки | — |
| backend/pwa/sections/invoice-workspace-state.js | совпали строки | permissions,metaBody |
| backend/pwa/sections/invoice-workspace.js | сравнить | workspaceHref,positions |
| backend/pwa/sections/invoice-workspace.test.mjs | сравнить | modules |
| backend/pwa/sections/item-orders.js | совпали строки | orderedBlock |
| backend/pwa/sections/kit.js | сравнить | — |
| backend/pwa/sections/lookups.js | совпали строки | partnerAction |
| backend/pwa/sections/order-work.js | совпали строки | orderWork |
| backend/pwa/sections/products.js | сравнить | productPhotoFallback,productOverview |
| backend/pwa/sections/request-baskets.js | сравнить | serializeBasket,basketActions,toFormation |
| backend/pwa/sections/request-board-stages.js | совпали строки | — |
| backend/pwa/sections/request-bulk-browser.test.mjs | совпали строки | test |
| backend/pwa/sections/request-bulk.js | сравнить | — |
| backend/pwa/sections/request-bulk.test.mjs | сравнить | selection |
| backend/pwa/sections/request-cart-catalog.js | совпали строки | catalogRows |
| backend/pwa/sections/request-cart-drafts.js | совпали строки | storeCart,unconfirmedCarts |
| backend/pwa/sections/request-cart-output.js | сравнить | supplierRequestRows |
| backend/pwa/sections/request-cart-section.js | сравнить | discardPendingFromBrowser,requestCartSection |
| backend/pwa/sections/request-cart.js | сравнить | from,makeForm |
| backend/pwa/sections/request-facts.js | совпали строки | — |
| backend/pwa/sections/request-invoice-actions.js | сравнить | invoiceActions |
| backend/pwa/sections/request-receipt-stock.js | совпали строки | — |
| backend/pwa/sections/request-step.js | сравнить | supplierChips,advance |
| backend/pwa/sections/request-step.test.mjs | совпали строки | String,component,test |
| backend/pwa/sections/request-supplier-groups.js | совпали строки | groupBySupplier |
| backend/pwa/sections/request-supplier-groups.test.mjs | совпали строки | test |
| backend/pwa/sections/requests.js | сравнить | patchStatus,sideForm,stepFoot |
| backend/pwa/sections/salesorders.js | сравнить | runPane |
| backend/pwa/sections/search-fill-browser.test.mjs | совпали строки | fixture,test |
| backend/pwa/sections/work-launch.js | совпали строки | openLaunch,planSummary,sideForm |
| backend/pwa/ui/kit/basics.js | совпали строки | variantBody,headTabsCard,cardBase,section |
| backend/pwa/ui/kit/board.js | сравнить | mountBoard |
| backend/pwa/ui/kit/card-gallery.js | совпали строки | cardPhotos,gallery |
| backend/pwa/ui/kit/card-gallery.test.mjs | сравнить | fixture,test |
| backend/pwa/ui/kit/card.js | сравнить | getPref,openCard |
| backend/pwa/ui/kit/drag.js | сравнить | afterDrag,draggable |
| backend/pwa/ui/kit/form.js | сравнить | setOpen |
| backend/pwa/ui/kit/gallery.js | совпали строки | carousel,zoom |
| backend/pwa/ui/kit/gallery.test.mjs | сравнить | fixture |
| backend/pwa/ui/kit/kit.css | сравнить | — |
| backend/pwa/ui/kit/pick.js | сравнить | addEventListener,attachCombo |
| backend/pwa/ui/kit/pop-menu.js | сравнить | openPopMenu |
| backend/pwa/ui/kit/screens/blocks.js | совпали строки | overviewGrid |
| backend/pwa/ui/kit/screens/card.js | сравнить | screenCard |
| backend/pwa/ui/kit/stock-pic.js | сравнить | — |
| backend/src/common/catalog/product.schema.ts | сравнить | — |
| backend/src/common/data-version/data-version.service.ts | совпали строки | — |
| backend/src/common/invoice-amounts.ts | совпали строки | financials |
| backend/src/common/product-owner-port.ts | сравнить | — |
| backend/src/common/roles-hierarchy.ts | совпали строки | roleLabelOf |
| backend/src/common/shared-collections/fields.ts | совпали строки | — |
| backend/src/common/supply-scope.ts | совпали строки | — |
| backend/src/modules/admin/collections-admin.controller.ts | совпали строки | — |
| backend/src/modules/finance/finance.service.ts | совпали строки | — |
| backend/src/modules/product/index.ts | совпали строки | — |
| backend/src/modules/product/product-writes.ts | сравнить | collapsed |
| backend/src/modules/product/product.module.ts | совпали строки | — |
| backend/src/modules/product/product.service.ts | совпали строки | — |
| backend/src/modules/salesorders/salesorders.controller.ts | сравнить | — |
| backend/src/modules/salesorders/salesorders.service.ts | сравнить | — |
| backend/src/modules/showcase/showcase-clone.ts | сравнить | — |
| backend/src/modules/showcase/showcase.controller.ts | сравнить | — |
| backend/src/modules/showcase/showcase.service.ts | сравнить | facetIds |
| backend/src/modules/supply/dto-baskets.ts | сравнить | — |
| backend/src/modules/supply/dto-invoice.ts | совпали строки | — |
| backend/src/modules/supply/invoice-financials.ts | совпали строки | — |
| backend/src/modules/supply/supply-basket.controller.ts | совпали строки | — |
| backend/src/modules/supply/supply-basket.schema.ts | совпали строки | — |
| backend/src/modules/supply/supply-basket.service.ts | сравнить | — |
| backend/src/modules/supply/supply-invoice-payments.service.ts | совпали строки | — |
| backend/src/modules/supply/supply-invoice-rules.ts | совпали строки | String |
| backend/src/modules/supply/supply-invoice.http.spec.ts | совпали строки | describe |
| backend/src/modules/supply/supply-invoice.schema.ts | совпали строки | — |
| backend/src/modules/supply/supply-invoice.service.ts | сравнить | — |
| backend/src/modules/supply/supply-request.schema.ts | совпали строки | — |
| backend/src/modules/supply/supply.bulk.spec.ts | совпали строки | describe |
| backend/src/modules/supply/supply.controller.ts | сравнить | — |
| backend/src/modules/supply/supply.module.ts | сравнить | — |
| backend/src/modules/supply/supply.service.ts | сравнить | — |
| backend/src/modules/supply/undated-payment.ts | совпали строки | — |
| backend/test/e2e/c301-request-baskets.e2e-spec.ts | совпали строки | describe |
| backend/test/e2e/supply-catalog-bulk.e2e-spec.ts | совпали строки | describe |
| docs/DESIGN.md | сравнить | — |
| docs/MAP.md | сравнить | — |
| docs/PRODUCT.md | сравнить | — |
| docs/TEST-LOG.md | сравнить | — |
| docs/crew/BOARD.md | сравнить | — |
| docs/data-model.md | сравнить | — |
| docs/openapi.json | сравнить | — |
| docs/roles/maps/backend.md | сравнить | — |
| docs/roles/maps/designer.md | сравнить | — |
| docs/roles/maps/frontend.md | сравнить | — |
| docs/roles/maps/qa.md | сравнить | — |
| starozhil/PLAN.md | сравнить | — |
| tools/atlas-code-reviewed.json | сравнить | — |
| docs/crew/C303-catalog-cart-layout/REPORT.md | идентичен | — |
| docs/crew/C303-catalog-cart-layout/TZ.md | идентичен | — |
| docs/crew/C303-catalog-cart-layout/UI-REVIEW.md | идентичен | — |
| docs/crew/C304-request-basket-moves/REPORT-FRONTEND.md | идентичен | — |
| docs/crew/C304-request-basket-moves/REPORT.md | идентичен | — |
| docs/crew/C304-request-basket-moves/TZ.md | идентичен | — |
| docs/crew/C304-request-basket-moves/UI-REVIEW.md | идентичен | — |
| docs/crew/C305-product-purchase-baskets/REPORT-FRONTEND.md | идентичен | — |
| docs/crew/C305-product-purchase-baskets/REPORT.md | идентичен | — |
| docs/crew/C305-product-purchase-baskets/TZ.md | идентичен | — |
| docs/crew/C305-product-purchase-baskets/UI-REVIEW.md | идентичен | — |
| docs/crew/C306-shipping-dimensions/ANALYSIS.md | отдельный | — |
| docs/crew/C306-shipping-dimensions/REPORT.md | отдельный | — |
| docs/crew/C306-shipping-dimensions/TZ.md | отдельный | — |
| docs/crew/C306-shipping-dimensions/UI-REVIEW.md | отдельный | — |
| docs/crew/C307-basket-board-return/DRAG-REPORT.md | идентичен | — |
| docs/crew/C307-basket-board-return/DRAG-TZ.md | отличается | — |
| docs/crew/C307-basket-board-return/INVOICE-FLOW-REPORT.md | идентичен | — |
| docs/crew/C307-basket-board-return/INVOICE-FLOW-TZ.md | идентичен | — |
| docs/crew/C307-basket-board-return/REPORT-FRONTEND.md | идентичен | — |
| docs/crew/C307-basket-board-return/REPORT.md | идентичен | — |
| docs/crew/C307-basket-board-return/RETURN-PAGE-TZ.md | идентичен | — |
| docs/crew/C307-basket-board-return/TZ.md | идентичен | — |
| docs/crew/C307-basket-board-return/UI-REVIEW.md | идентичен | — |
| docs/crew/C308-invoice-attachment/BACKEND-REPORT.md | идентичен | — |
| docs/crew/C308-invoice-attachment/EXTRA-REPORT.md | идентичен | — |
| docs/crew/C308-invoice-attachment/PROMPT.md | идентичен | — |
| docs/crew/C308-invoice-attachment/REPORT.md | идентичен | — |
| docs/crew/C308-invoice-attachment/TZ.md | идентичен | — |
| docs/crew/C308-invoice-attachment/UI-REVIEW.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/AUDIT.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/BASKET-MENU-REPORT.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/BASKET-MENU-TZ.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/CATALOG-FILTERS-REPORT.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/CATALOG-FILTERS-TZ.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/CATALOG-HEADER.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/COMPACT-CART-REVIEW.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/ONE-BASKET-REPORT.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/ONE-BASKET-TZ.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/PROMPT.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/RELEASE-DESIGN-REVIEW.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/REPORT.md | отличается | — |
| docs/crew/C309-requests-screen-audit/SUPPLIER-PICK-REPORT.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/SUPPLIER-PICK-TZ.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/TZ.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/UI-REVIEW.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/VISUAL-REPORT.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/VISUAL-TZ.md | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/basket-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/basket-linked-mixed-editor.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/basket-linked-only-editor.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/basket-metadata.png | отдельный | — |
| docs/crew/C309-requests-screen-audit/evidence/basket-order-change-supplier.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-cart-revealed-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-cart-revealed-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-compact-review-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-compact-review-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-menu-dirty.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-one-basket-picker.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-one-basket-seven.png | отличается | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-profile-cart-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-profile-cart-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-profile-filters-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-profile-filters-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-request-1153-draft-light-before-visual.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-request-1153-draft-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-request-issued-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-requests-help-atlas.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-requests-table-formation.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-stock-partial-4-of-10.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/c309-stock-partial-6-remain.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/cart-expanded-1154.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/cart-table-actual.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/catalog-channel-stand.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/catalog-header-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/catalog-header-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/catalog-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/catalog-profiles-stand.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/catalog-stepper-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/catalog-stepper-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/menu-basket-stand.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/one-basket-actual.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/release-basket-menu-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/release-product-basket-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/release-supplier-picker-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/request-supplier-picker.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/stand-request-1153-before-visual.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/stand-request-1153.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/stand-request-invoice-before-visual.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/evidence/stand-request-invoice.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/visual-evidence/c309-request-1153-draft-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/visual-evidence/c309-visual-1280-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/visual-evidence/c309-visual-1280-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/visual-evidence/c309-visual-1440-dark.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/visual-evidence/c309-visual-1440-light.png | идентичен | — |
| docs/crew/C309-requests-screen-audit/visual-evidence/c309-visual-photo-expanded.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-1280-dark.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-1280-light.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-before-dark.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-before-light.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-dark.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-details-dark.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-details-light.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-light-before-visual.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-light.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-single-dark.png | идентичен | — |
| docs/crew/C308-invoice-attachment/evidence/attachment-single-light.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/basket-attach-invoice.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/basket-collapsed-detach-confirm.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/basket-collapsed-pencil.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/basket-collapsed-return-reason.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/basket-invoice-partial-receipt.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/basket-linked-mixed-editor.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/basket-linked-only-editor.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/basket-ordered-and-paid.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/basket-returned-formation.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/full-e2e.json | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/qa-return-conflict-light.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/qa-return-restored-light.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/qa-return-retry-light.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/qa-right-payment-invoice-light.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/qa-right-receipt-invoice-dark.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/qa-three-collapsed-dark.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/qa-three-collapsed-light.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/qa-three-columns-dark.png | идентичен | — |
| docs/crew/C307-basket-board-return/evidence/qa-three-columns-light.png | идентичен | — |
| docs/crew/C306-shipping-dimensions/evidence/C306-clipboard-fallback-dark.png | отдельный | — |
| docs/crew/C306-shipping-dimensions/evidence/C306-order-partial-light.png | отдельный | — |
| docs/crew/C306-shipping-dimensions/evidence/C306-product-confirmed-dark.png | отдельный | — |
| docs/crew/C306-shipping-dimensions/evidence/C306-product-editor-dark.png | отдельный | — |
| docs/crew/C306-shipping-dimensions/evidence/C306-product-empty-light.png | отдельный | — |
| docs/crew/C306-shipping-dimensions/evidence/C306-product-revision-conflict-light.png | отдельный | — |
| docs/crew/C305-product-purchase-baskets/evidence/basket-catalog-meta-exact-sku-1440.png | идентичен | — |
| docs/crew/C305-product-purchase-baskets/evidence/basket-metadata-1440.png | идентичен | — |
| docs/crew/C305-product-purchase-baskets/evidence/basket-metadata.png | идентичен | — |
| docs/crew/C305-product-purchase-baskets/evidence/product-basket-order-result-1440.png | идентичен | — |
| docs/crew/C305-product-purchase-baskets/evidence/product-purchase-preview.png | идентичен | — |
| docs/crew/C305-product-purchase-baskets/evidence/product-saved-basket-preview-1440.png | идентичен | — |
| docs/crew/C305-product-purchase-baskets/evidence/product-saved-baskets-1440.png | идентичен | — |
| docs/crew/C305-product-purchase-baskets/evidence/work-launch-purchase-preview-1440.png | идентичен | — |
| docs/crew/C305-product-purchase-baskets/evidence/work-launch-remains-open-1440.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-audit-mixed-group-1440.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-audit-whole-drop-1440.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-column-scroll-dark.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-column-scroll-light.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-group-colors-dark.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-group-colors-light.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-linked-mixed-editor.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-linked-only-editor.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-linked-original-requests.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-move-order-selection-1440.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-move-two-sources-1440.png | идентичен | — |
| docs/crew/C304-request-basket-moves/evidence/basket-purchase-history.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-dark.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-light.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-order-change-supplier.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-order-search-supplier-narrow.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-order-two-suppliers.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-supplier-popup-after-reopen-1024.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-supplier-popup-after-reopen-1440.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-supplier-popup-open-1024.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-supplier-popup-open-1440.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-supplier-popup-search-1024.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/basket-supplier-popup-search-1440.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/board-forming-without-supplier-compact-1440.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/board-ordered-without-supplier-1440.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/catalog-dark.png | идентичен | — |
| docs/crew/C303-catalog-cart-layout/evidence/catalog-light.png | идентичен | — |
| deploy/synology/docs/crew/C309-requests-screen-audit/evidence/stand-request-1153-before-visual.png | отдельный | — |
| deploy/synology/docs/crew/C309-requests-screen-audit/evidence/stand-request-1153.png | отдельный | — |
| deploy/synology/docs/crew/C309-requests-screen-audit/evidence/stand-request-invoice-before-visual.png | отдельный | — |
| deploy/synology/docs/crew/C309-requests-screen-audit/evidence/stand-request-invoice.png | отдельный | — |
| backend/test/e2e/c303-basket-order.e2e-spec.ts | отличается | — |
| backend/test/e2e/c304-request-basket-moves.e2e-spec.ts | отличается | — |
| backend/test/e2e/c305-product-purchase-baskets.e2e-spec.ts | идентичен | — |
| backend/test/e2e/c306-shipping-dimensions.e2e-spec.ts | отдельный | — |
| backend/test/e2e/c307-basket-board-return.e2e-spec.ts | отличается | — |
| backend/test/e2e/c307-basket-detach-return.e2e-spec.ts | отличается | — |
| backend/test/e2e/c307-basket-invoice-flow.e2e-spec.ts | отличается | — |
| backend/test/e2e/c308-attachment-browser.e2e-spec.ts | идентичен | — |
| backend/test/e2e/c308-extra-fields.e2e-spec.ts | идентичен | — |
| backend/test/e2e/c308-invoice-attachment.e2e-spec.ts | идентичен | — |
| backend/src/common/supply-ordered-qty.ts | идентичен | — |
| backend/src/modules/salesorders/salesorder-shipping-packing.ts | отдельный | — |
| backend/src/modules/supply/basket-order-origin.ts | отличается | — |
| backend/src/modules/supply/basket-product-access.ts | идентичен | — |
| backend/src/modules/supply/dto-basket-templates.ts | идентичен | — |
| backend/src/modules/supply/invoice-attachment.ts | отличается | — |
| backend/src/modules/supply/invoice-extra-fields.ts | идентичен | — |
| backend/src/modules/supply/supply-basket-link.schema.ts | идентичен | — |
| backend/src/modules/supply/supply-basket-links.service.ts | отличается | — |
| backend/src/modules/supply/supply-basket-order.writer.ts | отличается | — |
| backend/src/modules/supply/supply-basket-template.controller.ts | идентичен | — |
| backend/src/modules/supply/supply-basket-template.schema.ts | идентичен | — |
| backend/src/modules/supply/supply-basket-template.service.ts | отличается | — |
| backend/src/modules/supply/template-cutting.ts | идентичен | — |
| backend/src/common/catalog/shipping-packing.dto.ts | отдельный | — |
| backend/src/common/catalog/shipping-packing.schema.ts | отдельный | — |
| backend/src/common/catalog/shipping-packing.ts | отдельный | — |
| backend/pwa/core/photo-url.js | отличается | — |
| backend/pwa/sections/c303-baskets-refresh.test.mjs | идентичен | — |
| backend/pwa/sections/c308-extra-fields-browser.test.mjs | идентичен | — |
| backend/pwa/sections/c308-invoice-attachment-browser.test.mjs | отличается | — |
| backend/pwa/sections/c309-related-entry-browser.test.mjs | отличается | — |
| backend/pwa/sections/c309-requests-screen-browser.test.mjs | отличается | — |
| backend/pwa/sections/invoice-attachment-extra.js | идентичен | — |
| backend/pwa/sections/invoice-attachment-form.js | отличается | — |
| backend/pwa/sections/product-purchase-baskets.js | идентичен | — |
| backend/pwa/sections/request-basket-lines.js | отличается | — |
| backend/pwa/sections/request-basket-moves.js | отличается | — |
| backend/pwa/sections/request-basket-order-card.js | отличается | — |
| backend/pwa/sections/request-basket-product.js | отличается | — |
| backend/pwa/sections/request-basket-purchase-menu.js | отличается | — |
| backend/pwa/sections/request-cart-filters.js | отличается | — |
| backend/pwa/sections/request-cart-layout.js | отличается | — |
| backend/pwa/sections/request-cart-profile.js | идентичен | — |
| backend/pwa/sections/request-cart-review-controls.js | отличается | — |
| backend/pwa/sections/request-cart-review-disclosure.js | отличается | — |
| backend/pwa/sections/request-cart-selection.js | отличается | — |
| backend/pwa/sections/request-position-card.js | отличается | — |
| backend/pwa/sections/request-supplier-pick.js | отличается | — |
| backend/pwa/sections/shipping-packing-editor.js | отдельный | — |
| backend/pwa/sections/shipping-packing.js | отдельный | — |
| backend/pwa/ui/kit/board-drag.js | отличается | — |

## 16 · scratch

В · Три снимка интерфейса.

сравнить — 3

| Путь | Результат | Функции |
|---|---|---|
| docs/crew/C296-invoice-amount-grid/invoice-amounts-13-dark.png | сравнить | — |
| docs/crew/C296-invoice-amount-grid/invoice-amounts-13-light.png | сравнить | — |
| docs/crew/C296-invoice-amount-grid/invoice-amounts-long-narrow.png | сравнить | — |

## 17 · ERP-check-1224

В · Два снимка интерфейса.

отдельный — 2

| Путь | Результат | Функции |
|---|---|---|
| narrow.png | отдельный | — |
| quick.png | отдельный | — |

## 18 · stash

Г · Смена поставщика и формы счёта. Сравнить с C297, сохранить проверку версии.

совпали строки — 5, сравнить — 28

| Путь | Результат | Функции |
|---|---|---|
| backend/pwa/fixtures/invoice-merge-data.mjs | совпали строки | — |
| backend/pwa/sections/atlas-data.js | сравнить | — |
| backend/pwa/sections/c275-supply-fields.test.mjs | сравнить | fixture |
| backend/pwa/sections/help-guide-data.js | сравнить | — |
| backend/pwa/sections/invoice-workspace-api.js | сравнить | writeInvoice |
| backend/pwa/sections/invoice-workspace-forms.js | сравнить | buildLineForm,buildMetaForm,buildWorkspaceForm |
| backend/pwa/sections/invoice-workspace-state.js | сравнить | metaBody |
| backend/pwa/sections/invoice-workspace.js | сравнить | — |
| backend/pwa/sections/invoice-workspace.test.mjs | сравнить | modules,test |
| backend/pwa/sections/kit.js | сравнить | — |
| backend/pwa/sections/partners-browser.test.mjs | сравнить | test |
| backend/pwa/sections/partners.js | сравнить | relatedRest |
| backend/pwa/sections/requests.js | совпали строки | — |
| backend/pwa/ui/kit/kit.css | сравнить | — |
| backend/pwa/ui/kit/screens/blocks.js | сравнить | — |
| backend/src/modules/partners/partners.service.ts | сравнить | — |
| backend/src/modules/partners/partners.shared-read.spec.ts | сравнить | customerDb |
| backend/src/modules/supply/dto-invoice.ts | совпали строки | — |
| backend/src/modules/supply/supply-invoice.service.spec.ts | сравнить | fakeRequests |
| backend/src/modules/supply/supply-invoice.service.ts | сравнить | — |
| backend/test/e2e/c296-invoice-amount-grid.e2e-spec.ts | совпали строки | — |
| backend/test/e2e/supply-invoices.e2e-spec.ts | сравнить | describe |
| docs/DESIGN.md | сравнить | — |
| docs/MAP.md | сравнить | — |
| docs/TEST-LOG.md | совпали строки | — |
| docs/crew/C173-passport-independent-release-check/VK-0003-2026-12-08.md | сравнить | — |
| docs/crew/C296-invoice-amount-grid/REPORT.md | сравнить | — |
| docs/crew/C296-invoice-amount-grid/UI-REVIEW.md | сравнить | — |
| docs/crew/C296-invoice-amount-grid/invoice-amounts-13-dark.png | сравнить | — |
| docs/crew/C296-invoice-amount-grid/invoice-amounts-13-light.png | сравнить | — |
| docs/crew/C296-invoice-amount-grid/invoice-amounts-long-narrow.png | сравнить | — |
| starozhil/PLAN.md | сравнить | — |
| tools/atlas-code-reviewed.json | сравнить | — |

## Ранее сохранённые ссылки NAS

Сравнение последней дельты с текущими файлами. Различия остаются на проверке, включая изменения после переноса.

| SHA | Цель | Точных файлов | Категория |
|---|---|---|---|
| 40d445bc | fix(pwa): возвращать фокус к КП по идентификатору после сортировки и поиска | 3/3 | А |
| 5e822865 | fix(supply): безопасно менять поставщика счёта C297 | 10/27 | А |
| cd7cdce6 | fix: унифицировать Excel снабжения и проверить переход из заказа | 5/13 | А |
| 2598fdc3 | fix(pwa): показывать нулевое количество задания и факт отгрузки без ложного итога | 3/7 | Г |
| 58b0f0e4 | test(pwa): загрузить модуль просмотра карточки в проверке счетов | 1/1 | А |
| 617d628b | fix: исключить привязку фото к позиции заказа по редактируемой ссылке КП | 5/8 | Г |
| 7f78cbea | fix(backend): оставить строку КП на первом листе при тесном бланке продолжения | 2/3 | Г |
| 8b2b7dd1 | fix(pwa): предупреждать о несохранённом переносе при конфликте плана Ганта | 2/5 | Г |
| eb35816f | docs: проверить проект связи новой фотографии с версией позиции КП | 0/8 | Г |
| ef49d8d5 | test(pwa): проверить ручной повтор загрузки КП при раскрытой строке | 0/1 | Г |
| f1aff9ff | fix(backend): переносить длинное слово в PDF КП по границам символов | 1/2 | Г |
| f676ac48 | fix(pwa): различать нулевые и неполные нормы в составе и себестоимости | 3/7 | Г |
| fccef662 | fix(pwa): показывать проектирование позиции после отмены задач изготовления | 1/5 | Г |
