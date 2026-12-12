#!/usr/bin/env bash
# Откат только приложения; Mongo, uploads и секреты не изменяются.
# На VM: bash deploy/synology/rollback.sh [backend.prev-<TS>] [--screens-only]
set -euo pipefail
cd "${DC_ROLLBACK_ROOT:-$(dirname "$0")/../..}"
PREV=""; SCREENS=0
for a in "$@"; do [[ "$a" == "--screens-only" ]] && SCREENS=1 || PREV="$a"; done
if [[ -z "$PREV" ]]; then
  for p in $(find . -maxdepth 1 -type d -name 'backend.prev-*' -printf '%f\n' | sort -r); do
    [[ -f ".rollback-${p#backend.prev-}" ]] && { PREV="$p"; break; }
  done
fi
[[ "$PREV" =~ ^backend\.prev-[0-9]{14}$ && -d "$PREV" ]] || { echo "ОТКАТ: СТОП — проверенная копия приложения не найдена"; exit 1; }
TS="${PREV#backend.prev-}"
META=".rollback-$TS"
IMAGE=""; RELEASE=""; MODE=""; REPLAY=""; RESERVE_FORMAT=""; RECOVERY="0"
if [[ -f "$META" ]]; then
  IMAGE="$(sed -n 's/^image=//p' "$META")"
  RELEASE="$(sed -n 's/^release=//p' "$META")"
  MODE="$(sed -n 's/^mode=//p' "$META")"
  REPLAY="$(sed -n 's/^receive_replay=//p' "$META")"
  RESERVE_FORMAT="$(sed -n 's/^reserve_format=//p' "$META")"
  RECOVERY="$(sed -n 's/^recovery_state=//p' "$META")"
fi
[[ "$MODE" == fast ]] && SCREENS=1
if [[ -e .receive-replay-epoch && "$REPLAY" != 1 ]]; then
  echo "ОТКАТ: СТОП — выбранная копия не поддерживает квитанции приёмки"; exit 1
fi
if [[ "$REPLAY" == 1 ]]; then
  [[ "$RELEASE" =~ ^[a-f0-9]{40}$ && "$IMAGE" =~ ^sha256:[a-f0-9]{64}$ ]] ||
    { echo "ОТКАТ: СТОП — не подтверждены SHA и образ совместимой копии"; exit 1; }
  if [[ $SCREENS == 1 && ( "$MODE" != fast || "$(docker inspect -f '{{.Image}}' datacore-backend)" != "$IMAGE" ) ]]; then
    echo "ОТКАТ: СТОП — экраны совместимой копии требуют того же серверного образа"; exit 1
  fi
fi
if [[ -n "$RESERVE_FORMAT" ]]; then
  [[ "$RESERVE_FORMAT" == 1 && "$MODE" == full && $SCREENS == 0 && "$REPLAY" == 1 &&
    "$RELEASE" =~ ^[a-f0-9]{40}$ && "$IMAGE" =~ ^sha256:[a-f0-9]{64}$ ]] ||
    { echo "ОТКАТ: СТОП — несовместимый манифест резерва или возврат только экранов"; exit 1; }
  TOOLS_HASH="$(sed -n 's/^tooling=//p' "$META")"
  TOOLS_DIR="deploy.prev-$TS/synology"
  if [[ ! "$TOOLS_HASH" =~ ^[a-f0-9]{64}$ ||
        "$(cd "$TOOLS_DIR" && sha256sum rollback.sh receive-reserve.sh | sha256sum | cut -d ' ' -f1)" != "$TOOLS_HASH" ]]; then
    echo "ОТКАТ: СТОП — инструменты резерва не прошли сверку"; exit 1
  fi
  source "$TOOLS_DIR/receive-reserve.sh"
  SCREENS_HASH="$(sed -n 's/^screens=//p' "$META")"
  VERSION_HASH="$(sed -n 's/^version=//p' "$META")"
  ADMIN_HASH="$(sed -n 's/^admin=//p' "$META")"
  COMPOSE_HASH="$(sed -n 's/^compose=//p' "$META")"
  if [[ ! "$SCREENS_HASH" =~ ^[a-f0-9]{64}$ || ! "$VERSION_HASH" =~ ^[a-f0-9]{64}$ || ! "$ADMIN_HASH" =~ ^[a-f0-9]{64}$ ||
        ! "$COMPOSE_HASH" =~ ^[a-f0-9]{64}$ ||
        "$(receive_screens_digest "$PREV")" != "$SCREENS_HASH" ||
        "$(sha256sum "$PREV/pwa/version.json" | cut -d ' ' -f1)" != "$VERSION_HASH" ||
        "$(sha256sum "$PREV/admin/index.html" | cut -d ' ' -f1)" != "$ADMIN_HASH" ||
        "$(sha256sum "docker-compose.prod.yml.prev-$TS" | cut -d ' ' -f1)" != "$COMPOSE_HASH" ||
        "$(docker image inspect -f '{{.Id}}' "$IMAGE")" != "$IMAGE" ||
        "$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$IMAGE")" != "$RELEASE" ]]; then
    echo "ОТКАТ: СТОП — образ или файлы резерва не прошли сверку"; exit 1
  fi
fi
if [[ $SCREENS == 1 ]]; then
  [[ -d "$PREV/pwa" && -d "$PREV/admin" ]] || { echo "ОТКАТ: СТОП — копия экранов неполна"; exit 1; }
  rm -f .release-commit .receive-replay-recovery
  bash deploy/synology/sync-dir.sh "$PREV/pwa" backend/pwa --skip version.json
  bash deploy/synology/sync-dir.sh "$PREV/admin" backend/admin
  [[ ! -f "$PREV/pwa/version.json" ]] || cp -p "$PREV/pwa/version.json" backend/pwa/version.json
else
  # Образ фиксируется по ID до сборки; mutable :prev — только совместимость со старыми копиями.
  if [[ -z "$IMAGE" ]]; then IMAGE="$(docker image inspect -f '{{.Id}}' datacore-backend:prev)"; fi
  [[ "$IMAGE" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "ОТКАТ: СТОП — прежний image ID не подтверждён"; exit 1; }
  docker image inspect "$IMAGE" >/dev/null
  [[ -d "deploy.prev-$TS" && -f "docker-compose.prod.yml.prev-$TS" ]] || { echo "ОТКАТ: СТОП — копия кода/compose неполна"; exit 1; }
  NAME="$(docker inspect -f '{{.Config.Image}}' datacore-backend)"
  [[ ! -e "backend.failed-$TS" && ! -e "deploy.failed-$TS" ]] || { echo "ОТКАТ: СТОП — каталог неудачного выпуска уже существует"; exit 1; }
  docker tag "$IMAGE" "$NAME"
  rm -f .release-commit .receive-replay-recovery
  # Старый скрипт продолжает выполняться из своего открытого файла после перемещения deploy.
  [[ ! -e backend ]] || mv backend "backend.failed-$TS"
  mv "$PREV" backend
  [[ ! -e deploy ]] || mv deploy "deploy.failed-$TS"
  mv "deploy.prev-$TS" deploy
  cp -p "docker-compose.prod.yml.prev-$TS" docker-compose.prod.yml
  docker compose -f docker-compose.prod.yml up -d --no-deps --no-build --pull never backend
fi
s=000
for i in $(seq 1 30); do
  s="$(curl --max-time 10 -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/health/ready || true)"
  [[ "$s" == 200 ]] && break; sleep 3
done
app="$(curl --max-time 10 -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/app/ || true)"
if [[ "$s" == 200 && "$app" == 200 ]]; then
  if [[ "$REPLAY" == 1 && "$(docker inspect -f '{{.Image}}' datacore-backend)" != "$IMAGE" ]]; then
    echo "ОТКАТ: СБОЙ — запущенный образ не совпал с манифестом"; exit 1
  fi
  if [[ "$RESERVE_FORMAT" == 1 ]]; then
    if [[ "$(curl --max-time 10 -fsS http://127.0.0.1:3001/app/version.json | sha256sum | cut -d ' ' -f1)" != "$VERSION_HASH" ||
          "$(curl --max-time 10 -fsS http://127.0.0.1:3001/admin/index.html | sha256sum | cut -d ' ' -f1)" != "$ADMIN_HASH" ]]; then
      echo "ОТКАТ: СБОЙ — образ или экраны после возврата не совпали"; exit 1
    fi
  fi
  if [[ "$RELEASE" =~ ^[0-9a-f]{40}$ ]]; then
    if [[ "$REPLAY" == 1 ]]; then
      printf '%s %s\n' "$RELEASE" "$IMAGE" > .receive-replay-writer.tmp
      mv .receive-replay-writer.tmp .receive-replay-writer
    fi
    if [[ "$RECOVERY" == 1 ]]; then
      printf '%s\n' "$RELEASE" > .receive-replay-recovery
    else
      printf '%s\n' "$RELEASE" > .release-commit
    fi
  fi
  echo "ОТКАТ: ОК — прежние код и образ возвращены; health 200; приложение 200"
else
  echo "ОТКАТ: СБОЙ — health $s; приложение $app"; exit 1
fi
