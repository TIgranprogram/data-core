# C141 — удаление старых формы и мастера паспорта (29.11.2026)

Пункт чек-листа D: «Удалены мёртвые модули fill/wizard с диска (сейчас не зовутся с входов)».

## Что удалено

`backend/pwa/sections/passports/`: `passport-wizard.js` (274 стр.), `form.js` (272), `wire-form.js` (179), `product-block.js` (313), `materials.js` (94).
Тесты этих модулей: `product-block.test.mjs`, `product-block-create.test.mjs`; из `choice-regressions.test.mjs` убраны три проверки старой формы и материалов, живая проверка быстрого выбора в `book-choices.js` оставлена.

## Почему безопасно

`git grep` по `backend/pwa` (без `vendor`) до удаления: единственные импорты удаляемых файлов — друг из друга (`form.js` → `wire-form.js`, `product-block.js`, `materials.js`); `passport-wizard.js` не импортировал никто. Входы правки и выпуска идут через книжку (`openBookEditor`, `openBookForProduct`), ворота `book-etalon-gate.test.mjs` запрещают возврат `passportFill`/`passportWizard`.

## Проверки

- `node tools/dc.mjs check`: tsc 0 ошибок; юнит 4365/4365; импорты 445 файлов, ошибок 0; тесты приложения 108 файлов; рисунок модуля PASS; design-lint ок; циклы и границы ок; карта сайта ок; участки 2420/2420; входы эталонов ок; карточки Старожила 2/2; Пульт ок.
- `node backend/scripts/pwa-import-check.mjs`: 445 файлов, 0 ошибок.
- `node --test backend/pwa/sections/passports/choice-regressions.test.mjs`: 1/1.
- `node tools/dc.mjs atlas docs --review` после удаления (код блока изменился).

## Документы

- `docs/MAP.md`: строка о `form-state.js`/`product-block.js` заменена на факт удаления и единый вход через книжку.
- `backend/pwa/ui/funnel.js`: комментарий больше не ссылается на удалённую форму.

## Что осталось в C141

- smoke владельца на стенде: картинки на листе, перевыпуск/PDF выпущенного паспорта;
- `data-focus` на блоках вместо эвристик (меняет переходы «Сначала» — нужна приёмка вида);
- коммит по слову «коммить».