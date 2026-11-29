# Personal Data Core

**Data Core** объединяет заказы, снабжение, склад и финансы в приложении «Рабочее место». Сотрудники работают с одной базой MongoDB через API на NestJS. Приложение и панель администратора размещены на виртуальной машине Synology.

```
Google-таблица / скрипт / приложение / ИИ-агент
                    ↓ JWT или ключ kppd_
          REST API Data Core (/db/api)
                    ↓
          MongoDB datacore (rs0, --auth, ежедневный бэкап)
```

Внешние клиенты работают через API. Старая CRM раньше подключалась к Mongo напрямую. Последняя проверка прав на рабочей VM 24.11.2026 зафиксировала остановленный `kppdf-backend` и пустой список ролей пользователя Mongo `kppdf`. [Проверка состояния CRM и ролей MongoDB](docs/crew/C260-warehouses-api-slice/CHECKLIST.md).

## Адреса

| Что | Где |
|--|--|
| Админка | `https://kppdf-crm.ru/db/admin/` (из домашней сети также `http://<IP-VM>:3001/admin`) |
| Приложение «Рабочее место» | `https://kppdf-crm.ru/db/app/` (ПК и телефон) |
| API | `https://kppdf-crm.ru/db/api/...` |
| Корень домена `/` | Исторический вход CRM. Текущее назначение требует отдельной проверки. Для «Рабочего места» используйте `/db/app/`. |
| Контракт API | [docs/openapi.json](docs/openapi.json) (Swagger UI в prod выключен) |

## Навигация

> 🤖 **ИИ-агентам:** начинать с [AGENTS.md](AGENTS.md).

| Документ | Что внутри |
|--|--|
| [docs/CONNECT.md](docs/CONNECT.md) | Как подключить любое приложение: ключ, примеры, хранилище `/api/apps` |
| [starozhil/PLAN.md](starozhil/PLAN.md) | План проекта и состояние работ |
| [ROADMAP.md](ROADMAP.md) | Где мы и куда дальше |
| [VISION.md](VISION.md) | Зачем проект и принципы |
| [docs/MAP.md](docs/MAP.md) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/data-model.md](docs/data-model.md) | Код, устройство, сущности |
| [deploy/synology/README.md](deploy/synology/README.md) | Сервер: деплой, туннель `/db/`, единая база, откат |
| [docs/PRODUCT.md](docs/PRODUCT.md) | Возможности «Рабочего места» и принятые решения по продукту |
| [deploy/backup-pull/README.md](deploy/backup-pull/README.md) | Копия бэкапов на Windows-ПК, восстановление |
| [docs/HISTORY.md](docs/HISTORY.md) | Что сделано и как проверялось |

## Структура

```
data-core/
├── AGENTS.md / CLAUDE.md   ← вход для ИИ-агентов
├── backend/                ← NestJS API (src/, admin/ — админка, pwa/ — приложение, test/, scripts/)
├── docker-compose.yml      ← локальный контур: mongo:4.4 (rs0, --auth) + backend
├── docker-compose.prod.yml ← контур на VM
├── deploy/synology/        ← выкладка (release.sh), бэкап (backup.sh), туннель, nginx-блок /db/
├── deploy/backup-pull/     ← копия бэкапов на Windows
├── .claude/                ← скиллы агентов и настройки доступа
└── docs/                   ← CONNECT, TASKS, MAP, ARCHITECTURE, data-model, HISTORY, openapi.json
```

## Локальный запуск

```bash
cp .env.example .env    # заполнить секреты (JWT_*, ADMIN_PASSWORD, MONGO_*)
docker compose up -d --build
curl -sf http://localhost:3001/api/health/ready
```
Порты на этой машине: API `:3001`, Mongo `127.0.0.1:27018` (`HOST_PORT`, `MONGO_PORT` в `.env`; 3000/27017 заняты другим контуром). Mongo — `4.4` (CPU VM без AVX).

## Безопасность и бэкапы

- Mongo публикуется на `127.0.0.1` с `--auth` и keyfile. API использует `datacore`, резервное копирование — `root`. Для исторической учётной записи `kppdf` действуют условия передачи записи. [Порядок передачи](docs/crew/C274-agent-architecture-audit/WRITER-HANDOFF.md).
- API: JWT или ключ `kppd_` (TTL, отзыв, права read / write / full + список приложений); rate-limit; аудит.
- Бэкап: VM ежедневно 03:00 → `/var/lib/datacore/backups` (14 дней) + копия на этот ПК → `D:\datacore-backups` (30 дней). Restore проверен.

_Проект выделен из kppdf-8.0 в октябре 2026 года. Данные CRM перенесены в общую базу 18.10.2026._
