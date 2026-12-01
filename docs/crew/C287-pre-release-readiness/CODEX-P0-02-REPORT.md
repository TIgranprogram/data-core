# C287 P0-02 — отчёт обновления зависимостей

- Ветка `wip/c287-deps`, коммит `348bc247`, база `e21c0a43`.
- 2026-12-01: смёржено в main **без squash** → merge SHA `6b687225` (предок `348bc247` сохранён).
- Обновлены: mongoose 8.24.7, joi 17.13.9, multer 2.5.0, sharp 0.35.5, compression 1.8.2.
- Overrides: proxy-addr 2.0.8, body-parser 1.20.9, cross-spawn 7.1.0, multer 2.5.0, glob 10.5.0, brace-expansion@1 1.1.20, brace-expansion@2 2.1.6, js-yaml 4.3.2, lodash 4.18.0.
- `js-yaml` и `lodash` не прямые зависимости package.json → только через overrides.
- На merge SHA: `corepack pnpm install --frozen-lockfile` exit 0; `pnpm audit --prod --json` → **0 critical / 0 high / 17 moderate / 0 low** (exit 1 из-за moderate).
- Повтор на `6b687225`: `tsc` 0 · `jest` 430/430 и 4399/4399 · `nest build` 0.
- Риск: glob 7→10 и js-yaml 3→4 принудительно через override; E2E на этом SHA не запускался.
- 17 moderate: список fix/accept для владельца — `evidence/c287-p0-02-merged/moderate-fix-accept.md` (`file-type`×2 = fix, остальное accept).
- Независимый ревьюер ветки deps: PASS.
- Evidence ветки: `evidence/c287-p0-02/`. Evidence после merge: `evidence/c287-p0-02-merged/`.
