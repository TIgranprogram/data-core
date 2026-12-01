# C287 — file-type ×2 (moderate): fix

- Ветка `wip/c287-moderate` от `fa2107a3`; в main не мержено.
- `file-type` 20.4.1 → **21.3.4** через `pnpm.overrides` (patched ≥21.3.2, advisory GHSA-5v7r-6r5c-r473 и GHSA-j47w-4g3g-c36v).
- Достижимость в приложении: `FileTypeValidator`/`ParseFilePipe`/`fileTypeFromBuffer` в `backend/src` не используются; Nest грузит `file-type` динамическим `import()` только внутри `FileTypeValidator` → риск рантайма нулевой.
- Audit: moderate **17 → 15** (file-type×2 убраны), critical 0 / high 0; exit 1 из-за остальных moderate.
- Проверки: `tsc` 0, юнит 430/430 (4399), `nest build` 0.
- Изменены: `backend/package.json`, `backend/pnpm-lock.yaml`; evidence — `evidence/c287-moderate/`.
- Остальные moderate — accept по решению `c287-p0-02-merged/moderate-fix-accept.md`.
