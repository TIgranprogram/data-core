# C287 — черновик ТЗ: обновление зависимостей (P0-02)

> Черновик исполнителя. Финальное ТЗ и класс утверждает координатор; правки lockfile без решения не делаются.
> Основание: `TRIAGE-2026-12-01.md` (audit `e21c0a43`: 3 critical, 34 high).

## Цель

Убрать 3 critical и рантайм-часть high так, чтобы `pnpm audit --prod` на новом lockfile не имел critical, а оставшиеся high были обоснованы или приняты владельцем.

## Границы

- Файлы: `backend/package.json`, `pnpm-lock.yaml` (только backend), при необходимости `pnpm.overrides`.
- **Не менять:** схему БД, контракт API, поведение модулей, прод/стенд, секреты.
- **Не трогать** C284-функции и чужой WIP.

## Пакеты

Прямые (bump в package.json):

| Пакет | Сейчас | Цель |
|--|--|--|
| mongoose | 8.24.1 | 8.24.7 |
| joi | ^17.13.0 | 17.13.9 |
| js-yaml | (lock) | 4.3.2 |
| multer | ^2.2.0 | 2.5.0 |
| sharp | ^0.35.3 | 0.35.5 |
| compression | ^1.7.4 | 1.8.2 |
| lodash | (lock) | 4.18.0 |

Через `pnpm.overrides` (транзитивные):

| Пакет | Цель | Причина |
|--|--|--|
| proxy-addr | 2.0.8 | critical; идёт через express |
| body-parser | 1.20.9+ | high DoS; через express |
| cross-spawn | 7.1.0 | critical; через execa, вне HTTP-пути |

## Порядок

1. Отдельная ветка от чистого `main` (сначала док-коммит WIP, P0-01).
2. Bump прямых пакетов; `pnpm install`; при native-сборке sharp — проверить платформу Windows.
3. Overrides для транзитивных; повторный `pnpm audit --prod --json` → 0 critical.
4. Проверки (из `backend/`): `npx tsc --noEmit` = 0; `npx jest --silent` все зелёные;
   `npx nest build` = 0; полный E2E на одноразовой Mongo (C285 lab) — по правилу L/XL.
5. Отдельно — `main.ts:198`: сузить `trust proxy` (число хопов/подсеть) вместо `true` (P1-07, решение владельца инфраструктуры).

## Риски и откат

- mongoose 8.24.1→8.24.7 — minor, но проверить countDocuments/sanitizeFilter и сессии.
- sharp — нативная сборка; при сбое вернуть прежнюю версию.
- Откат: revert коммита (package.json + lock) — данные и схема не меняются.

## Приёмка

- [ ] `pnpm audit --prod` на новом lock: 0 critical; high — список с решением (fix/accept) и владельцем.
- [ ] tsc 0, юнит зелёные, build 0; полный E2E на disposable Mongo привязан к SHA.
- [ ] `TRIAGE-2026-12-01.md` и `CHECKLIST.md` (P0-02) обновлены, evidence сохранён.
- [ ] Класс в ТЗ (ожидается L), агенты и проверки — по `docs/roles/README.md`.
