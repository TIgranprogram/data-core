# C288-ЗАВИСИМОСТИ · цепочка qs / Express (07.12.2026)

Статус порции: **частично применено локально**. Основание — [FINDINGS-REVIEW](FINDINGS-REVIEW.md) §«Зависимости» и текущий `pnpm audit --prod`.

## Что было установлено

| Путь | Версия qs |
|---|---|
| `express@4.22.1` → qs | **6.14.2** (уязвимая ветка advisory) |
| `body-parser@1.20.9` → qs | 6.16.2 |
| `supertest` → superagent → qs (dev) | 6.15.3 |

Прямых импортов `qs` / `qs.parse` / `qs.stringify` / `comma:true` / `arrayFormat` в `backend/src` **нет**. Express использует qs для разбора `req.query` (parse). Advisory stringify/DoS при `arrayFormat:'comma'` + `encodeValuesOnly` на приложение через штатный Express-parse **не переносится один в один**; Express maintainers отмечают, что сам Express не вызывает `qs.stringify`. Для HTTP-поверхности всё равно требуем закрытую версию в дереве.

## Advisory qs (исходный разбор)

| GHSA | Суть | Исправление |
|---|---|---|
| GHSA-q8mj-m7cp-5q26 | DoS в `stringify` при comma + encodeValuesOnly | ≥ 6.15.2 |
| GHSA-x5fp-wj9c-mxmx | comma parsing | см. реестр / ≥ 6.14.x patched line |
| GHSA-4mjr-xmp4-gh2g | parse→stringify | закрывается обновлённой веткой |
| GHSA-6pq8-jhm2-2vcw | враждебные значения stringify | закрывается обновлённой веткой |

Кандидат: **Express 4.22.3** (`qs: ~6.16.0`) + override **`qs: 6.16.2`** (уже тянется body-parser). Latest qs на момент сверки — 6.17.1; для Express-ветки 4.x выбран 6.16.2 как совместимый с `~6.16.0` без прыжка major.

## Применённые правки `backend/package.json`

- `express`: `4.22.1` → `4.22.3`
- `pnpm.overrides.qs`: `6.16.2`
- `pnpm.overrides.cross-spawn`: `7.1.0` → `7.1.1` (в актуальном audit стал **high**, патч ≥7.1.1)

## Проверки этой порции

1. `corepack pnpm install` в `backend/` — Express 4.22.3 установлен.
2. `corepack pnpm why qs` — все пути показывают **qs 6.16.2** (`node_modules/.pnpm/qs@6.16.2/...`).
3. `corepack pnpm audit --prod` после правки: **15** (14 moderate + **1 high**); advisory **qs и cross-spawn сняты**.
4. `node tools/dc.mjs check` — зелёный: tsc 0, юнит **4423/4423**, импорты и пульт ок (`tools/logs/20261207-142753-check.log`).

## Актуальный долг (не закрыт этой порцией)

Снимок audit после старта задачи уже шире исходных «16 moderate»:

- **mongoose 8.24.7** — high `GHSA-xfcm-rmv3-crmq` (+ moderate sanitizeFilter), патч ≥ 8.24.10 → отдельный открытый пункт плана [C288-MONGOOSE](../../../starozhil/PLAN.md#task-C288-MONGOOSE)
- **@nestjs/core** SSE — без `@Sse` в коде; major Nest 11 не трогаем в этой задаче
- uuid / ip-address / brace-expansion / fast-copy / minimatch / glob — по FINDINGS-REVIEW; следующий проход после mongoose

## Откат

Вернуть `express` на `4.22.1`, убрать override `qs`, вернуть `cross-spawn` на `7.1.0`, затем `pnpm install`.

## Коммит этой порции

- SHA: `862386ee94ed29f501ebea3c294f6f3036e4df34`
- Состав: `backend/package.json`, `backend/pnpm-lock.yaml`, этот отчёт, строки плана C288-ЗАВИСИМОСТИ и C288-MONGOOSE, строка доски.
