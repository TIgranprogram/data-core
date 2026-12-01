# C287 P0-02 — отчёт обновления зависимостей

- Ветка `wip/c287-deps`, база `e21c0a43`; main не тронут, WIP сохранён.
- Обновлены: mongoose 8.24.7, joi 17.13.9, multer 2.5.0, sharp 0.35.5, compression 1.8.2.
- Overrides: proxy-addr 2.0.8, body-parser 1.20.9, cross-spawn 7.1.0, multer 2.5.0, glob 10.5.0, brace-expansion@1 1.1.20, brace-expansion@2 2.1.6, js-yaml 4.3.2, lodash 4.18.0.
- `js-yaml` и `lodash` не прямые зависимости package.json → только через overrides.
- `pnpm install --no-frozen-lockfile`: exit 0; повторный прогон применил все overrides (первый — только часть).
- Audit до: 3 critical / 34 high. После: **0 critical / 0 high / 17 moderate / 0 low**; exit 1 из-за moderate.
- `tsc --noEmit`: 0; `jest --silent --runInBand`: 430/430 наборов, 4399/4399 тестов; `nest build`: 0.
- Риск: glob 7→10 и js-yaml 3→4 принудительно через override; build и юнит зелёные, E2E не запускался (по ТЗ).
- Изменены только `backend/package.json` и `backend/pnpm-lock.yaml`; код приложения не менялся.
- Evidence: `docs/crew/C287-pre-release-readiness/evidence/c287-p0-02/`.
- Коммит и push не выполнялись.
