#!/usr/bin/env bash
# Выкладка data-core на VM по ssh — единственный путь; по шагам skill `datacore-deploy`.
# Запуск из корня репо в Git Bash:   bash deploy/synology/release.sh [--data] [--drop-archive] [--force-urgent]
#   сначала ворота deploy/synology/preflight.sh — красное → выкладки нет;
#   без флагов — сама выбирает путь (печатает «== Путь: …»):
#     быстрый — менялись только экраны (backend/pwa, backend/admin) и файлы вне сервера (docs, tools, pult, *.md):
#               без сборки и перезапуска, экраны обновляются на месте (sync-dir.sh) в примонтированных папки; бэкап — если копии базы старше суток;
#     полный  — всё остальное (бэкап → архив HEAD → замена backend/ deploy/ → build → up → проверка);
#   --dry-run       — только показать, какой путь будет выбран, и выйти (ничего не меняет);
#   --full          — всегда полный путь;
#   --backup-only   — только защищённая офисная копия под штатным замком;
#   --receive-reserve=<SHA>@sha256:<ID> — проверенный резерв для первого безопасного перехода с v2.203;
#   --data          — плюс загрузка Excel-заказов с фото и привязка заказов «Спортсет» (повторно безопасно, ничего не задваивает);
#   --drop-archive  — после бэкапа: архивные таблицы прежнего приложения (app_supply_*, app_warehouse_*) выгружаются
#                     в /var/lib/datacore/backups/archive-<дата>/ и удаляются (разово, TASKS 7.2).
# Mongo-контейнер и CRM kppdf не трогаются: пересобирается и перезапускается только datacore-backend.
set -euo pipefail
# OpenSSH использует SHELL для ProxyCommand. Из desktop на Windows может прийти PowerShell,
# который не понимает POSIX exec; в Git Bash явно оставляем POSIX-оболочку для SSH.
if [[ "${OSTYPE:-}" == msys* || "${OSTYPE:-}" == cygwin* ]] && [[ -x /usr/bin/bash ]]; then export SHELL=/usr/bin/bash; fi
if [[ "${DC_RELEASE_LOGGED:-0}" != 1 ]]; then
  LOG="$(mktemp "${DC_RELEASE_LOG_DIR:-${TMPDIR:-/tmp}}/dc-release-XXXXXXXX.log")"
  RC=0
  DC_RELEASE_LOGGED=1 bash "$0" "$@" >"$LOG" 2>&1 || RC=$?
  grep -E '^== Цель:|^== Путь:|^  ✓|^ВОРОТА:|^БЭКАП:|^ОТКАТ:|^ГОТОВО |^СТОП:' "$LOG" | tail -8 || true
  [[ $RC == 0 ]] || { echo "ВЫПУСК: СТОП (код $RC)"; tail -3 "$LOG"; }
  echo "Полный лог: $LOG"
  exit "$RC"
fi
if [[ -v VM || -v KEY || -n "${DC_RELEASE_SSH_CONFIG:-}" ]]; then
  [[ -n "${VM:-}" && -n "${KEY:-}" ]] || { echo "СТОП: укажите VM и KEY вместе"; exit 1; }
fi
VM="${VM:-tiit@192.168.1.52}"
KEY="${KEY:-$HOME/.ssh/kppdf80-vm}"
ORDERS_DIR="${ORDERS_DIR:-для анализа/заказы}"
[[ "$VM" =~ ^([a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]] ||
  { echo "СТОП: нужен SSH-алиас или адрес узла"; exit 1; }
[[ -f "$KEY" && -r "$KEY" ]] && [[ "$KEY" == /* || "$KEY" =~ ^[a-zA-Z]:/ ]] ||
  { echo "СТОП: для SSH нужен абсолютный путь к читаемому ключу"; exit 1; }
SSH_OPTS=(-i "$KEY" -o BatchMode=yes -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o IdentitiesOnly=yes)
if [[ -n "${DC_RELEASE_SSH_CONFIG:-}" ]]; then
  [[ "$DC_RELEASE_SSH_CONFIG" == /* || "$DC_RELEASE_SSH_CONFIG" =~ ^[a-zA-Z]:/ ]] &&
    [[ -f "$DC_RELEASE_SSH_CONFIG" && -r "$DC_RELEASE_SSH_CONFIG" ]] ||
    { echo "СТОП: отдельному SSH-профилю нужен абсолютный путь к читаемому файлу"; exit 1; }
  SSH_OPTS+=(-F "$DC_RELEASE_SSH_CONFIG")
fi
SSH=(ssh "${SSH_OPTS[@]}" "$VM")
DATA=0; DROP=0; URGENT=""; DRY=0; FORCE_FULL=0; BACKUP_ONLY=0; RESERVE=""; PROTECTED=0; WRITER=0
for a in "$@"; do
  case "$a" in
    --data) DATA=1 ;;
    --drop-archive) DROP=1 ;;
    --force-urgent) URGENT=--force-urgent ;;
    --dry-run) DRY=1 ;;
    --full) FORCE_FULL=1 ;;
    --backup-only) BACKUP_ONLY=1 ;;
    --receive-reserve=*) [[ -z "$RESERVE" ]] || { echo "СТОП: резерв указан повторно"; exit 1; }; RESERVE="$a" ;;
    --rollback) ;;
    *) echo "СТОП: неизвестный аргумент"; exit 1 ;;
  esac
done

cd "$(git rev-parse --show-toplevel)"
# Получатель сверяет весь сценарий до исполнения. Статус команды действителен
# только вместе с последней строкой-квитанцией. Дочерние команды не читают сценарий.
remote_script() {
  local command="$1" body digest receiver output receipt rc
  body="$(cat)" || return 1
  [[ -n "$body" ]] || return 1
  if [[ -n "${2:-}" ]]; then body="$2"$'\n'"$body"; fi
  if [[ -n "${3:-}" ]]; then body+=$'\n'"$3"; fi
  digest="$(printf '%s\n' "$body" | sha256sum | cut -d ' ' -f1)" || return 1
  receiver='set -eu; digest=$1; shift
if [[ "${1:-}" == -- ]]; then shift; fi
file=$(mktemp)
cleanup() { rm -f -- "$file"; }; trap cleanup EXIT
cat > "$file"
actual=$(sha256sum "$file"); test "${actual%% *}" = "$digest"
bash -n "$file"
rc=0; bash "$file" "$@" </dev/null || rc=$?
printf "\nDC-RELEASE-END %s %d\n" "$digest" "$rc"'
  command="${command/bash -s/bash -c \'$receiver\' release-stdin $digest}"
  if output="$(printf '%s\n' "$body" | "${SSH[@]}" "$command")"; then
    receipt="${output##*$'\n'}"
    if [[ "$receipt" == "DC-RELEASE-END $digest "* ]]; then
      rc="${receipt##* }"
      if [[ "$rc" =~ ^(0|[1-9][0-9]{0,2})$ && "$receipt" == "DC-RELEASE-END $digest $rc" ]] && (( rc <= 255 )); then
        printf '%s' "${output%"$receipt"}"
        return "$rc"
      fi
    fi
  fi
  [[ -z "$output" ]] || printf '%s\n' "$output"
  if [[ "${LOCKED:-0}" == 1 ]]; then UNCERTAIN=1; fi
  if [[ "$1" == 'bash -s -- acquire-release '* ]]; then
    echo "СТОП: захват не подтверждён, проверить владельца .ha-operation перед повтором" >&2
  fi
  echo "СТОП: нет полной квитанции серверного сценария" >&2
  return 1
}

server_gate() {
  local operation="$1" token="$2" expected="${3:-}" action="${4:-}" helpers
  helpers="$(cat deploy/ha/switch/release-artifact.sh)" || return 1
  remote_script "bash -s -- $operation $token $expected $action" "$helpers" <<'GATE'
set -euo pipefail
cd /opt/data-core

switch_dir() {
  local dir
  dir="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/host-switch"}}{{println .Source}}{{end}}{{end}}' datacore-backend)" &&
    [[ "$dir" == /* && "$dir" != *$'\n'* && -d "$dir" && ! -L "$dir" ]] &&
    printf '%s\n' "$dir"
}

primary_site() (
  local sw="$1" action="$2" self port state status pattern
  [[ "$action" == release || "$action" == rollback ]] || return 1
  self="$(docker inspect -f '{{range .Config.Env}}{{if ge (len .) 8}}{{if eq (slice . 0 8) "HA_SELF="}}{{println (slice . 8)}}{{end}}{{end}}{{end}}' datacore-backend)" || return 1
  case "$self" in home) port=4201 ;; office) port=4203 ;; *) return 1 ;; esac

  # Тот же локальный источник роли, что у моста. Возвращаем только признак допуска.
  state="$(timeout 15 docker exec datacore-mongo sh -c '
    exec mongo --quiet -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" \
      --authenticationDatabase admin datacore --eval "$1"
  ' sh 'var d=db.app_control_state.findOne({_id:"switch"});
    print(d && d.role==="main" && d.mode==="normal" &&
      (d.job==null || (d.job.step==="finish" && d.job.state==="done")) ? "main/normal" : "denied");' </dev/null)" || return 1
  [[ "$state" == main/normal ]] || return 1

  unset HA_SELF HA_VPS_SSH HA_VPS_KEY
  [[ -f "$sw/bridge.env" && ! -L "$sw/bridge.env" ]] || return 1
  . "$sw/bridge.env" || return 1
  [[ "${HA_SELF:-}" == "$self" && -n "${HA_VPS_SSH:-}" && -n "${HA_VPS_KEY:-}" ]] || return 1
  status="$(timeout 20 ssh -n -o BatchMode=yes -o ConnectTimeout=5 -o IdentitiesOnly=yes \
    -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -i "$HA_VPS_KEY" -- "$HA_VPS_SSH" status)" || return 1
  pattern="^domain=$self port=$port"$'\n''home=(up|down)'$'\n''office=(up|down)$'
  [[ "$status" =~ $pattern ]] || return 1
  if [[ "$action" == release ]]; then grep -qx "$self=up" <<<"$status" || return 1; fi
  printf '%s\n' "$self"
)

case "$1" in
  verify)
    sw="$(switch_dir)" && primary_site "$sw" "$2" ;;
  acquire-release)
    sw="$(switch_dir)"
    hold_watch_lock "$PWD" "$sw" "$2" release || { echo "СТОП: хост-мост занят или не подтверждён его замок"; exit 1; }
    # Отказ до любой записи выпуска снимает только собственный замок.
    trap 'release_operation_lock "$PWD" "$2" || echo "СТОП: проверить блокировку выпуска" >&2' EXIT
    trap 'exit 1' HUP INT TERM
    actual="$(primary_site "$sw" "$4")" && [[ "$actual" == "$3" ]] || { echo "СТОП: под замком не подтверждён тот же главный узел"; exit 1; }
    trap - EXIT HUP INT TERM ;;
  release)
    [[ "$(cat .ha-operation/owner)" == "$2" ]]
    rm -f .ha-operation/release.tgz .ha-operation/receive-reserve.tgz .ha-operation/expected-writer-image
    release_operation_lock "$PWD" "$2" ;;
  *) exit 1 ;;
esac
GATE
}
ACTION=release
if [[ " $* " == *" --rollback "* ]]; then
  ACTION=rollback
  [[ $# == 1 ]] || { echo "СТОП: --rollback запускается отдельно от флагов выпуска"; exit 1; }
fi
if [[ "$BACKUP_ONLY" == 1 && $# != 1 ]]; then
  echo "СТОП: --backup-only запускается отдельно"; exit 1
fi

check_release_space() {
  echo "== 0. Место на диске VM"
  "${SSH[@]}" 'df -h /var/lib/datacore | tail -1'
  local free_kb
  free_kb=$("${SSH[@]}" 'df -Pk /var/lib/datacore | tail -1 | awk "{print \$4}"')
  if [[ -z "$free_kb" || "$free_kb" -lt 2097152 ]]; then
    echo "СТОП: на VM свободно меньше 2 ГБ (${free_kb:-?} КБ) — проверьте доступное место и повторите"; exit 1
  fi
}

office_backup() {
  local log receipt rc=0
  local pattern='^DC-OFFICE-BACKUP snapshot-20[0-9]{2}-[0-9]{2}-[0-9]{2}_[0-9]{6}-[a-zA-Z0-9]{8} [a-f0-9]{64}$'
  log="$(mktemp)" || return 1
  remote_script "bash -s -- --office-release /opt/data-core" \
    '[[ "$(cat /opt/data-core/.ha-operation/owner)" == "'$1'" && -f /opt/data-core/.ha-operation/watch-held ]] || exit 1' \
    < deploy/synology/backup.sh >"$log" || rc=$?
  receipt="$(grep '^DC-OFFICE-BACKUP ' "$log" || true)"
  rm -f -- "$log"
  if (( rc != 0 )); then return "$rc"; fi
  if [[ ! "$receipt" =~ $pattern ]]; then
    UNCERTAIN=1
    echo "СТОП: нет однозначной квитанции публикации офисной копии" >&2
    return 1
  fi
  echo "БЭКАП: $receipt"
}

SITE="$(server_gate verify "$ACTION")" && [[ "$SITE" =~ ^(home|office)$ ]] ||
  { echo "СТОП: не подтверждены роль главного, обычный режим или маршрут VPS"; exit 1; }
echo "== Цель: $SITE, роль и маршрут VPS подтверждены"

if [[ " $* " == *" --rollback "* ]]; then
  TOKEN="release-rollback-$(date +%s)-$RANDOM-$RANDOM"
  server_gate acquire-release "$TOKEN" "$SITE" "$ACTION"
  if remote_script "bash -s -- $TOKEN" <<'ROLLBACK'
set -eu
cd /opt/data-core
[[ "$(cat .ha-operation/owner)" == "$1" && -f .ha-operation/watch-held ]]
bash deploy/synology/rollback.sh
ROLLBACK
  then
    server_gate release "$TOKEN"
  else
    echo "ОТКАТ: результат не подтверждён, блокировка выпуска сохранена"
    exit 1
  fi
  exit 0
fi

if [[ "$BACKUP_ONLY" == 1 ]]; then
  [[ "$SITE" == office ]] || { echo "СТОП: отдельная защищённая копия предназначена для офиса"; exit 1; }
  check_release_space
  TOKEN="release-backup-$(date +%s)-$RANDOM-$RANDOM"
  server_gate acquire-release "$TOKEN" "$SITE" "$ACTION"
  LOCKED=1; UNCERTAIN=0; RESULT=0
  office_backup "$TOKEN" || RESULT=$?
  if [[ "$UNCERTAIN" == 1 ]]; then
    echo "СТОП: исход копии неизвестен, блокировка сохранена"
    exit 1
  fi
  server_gate release "$TOKEN" || exit 1
  exit "$RESULT"
fi

# Выбор пути (быстрый / полный). Любое сомнение — полный. Пометка версии сервера — /opt/data-core/.release-commit,
# пишется только после успешной проверки, удаляется в начале выкладки и при откате.
PREV="$("${SSH[@]}" 'cat /opt/data-core/.release-commit 2>/dev/null || cat /opt/data-core/.receive-replay-recovery 2>/dev/null; true' 2>/dev/null | tr -d '[:space:]' || true)"
[[ "$PREV" =~ ^[0-9a-f]{7,40}$ ]] || PREV=""
VMOK="$("${SSH[@]}" 'docker inspect -f "{{range .Mounts}}{{.Destination}} {{end}}" datacore-backend 2>/dev/null | grep -q "/app/pwa" && echo yes; true' 2>/dev/null || true)"
MODE=full; WHY=""
if [[ $FORCE_FULL == 1 || $DATA == 1 || $DROP == 1 ]]; then WHY="задан флаг полной выкладки"
elif [[ -z "$PREV" ]]; then WHY="на сервере нет пометки прошлой выкладки"
elif ! git cat-file -e "$PREV^{commit}" 2>/dev/null || ! git merge-base --is-ancestor "$PREV" HEAD; then WHY="версия сервера не найдена в истории"
elif [[ "$VMOK" != yes ]]; then WHY="экраны на сервере ещё не подключены папкой"
else
  # --no-renames: перенос файла из backend/src в pwa виден и старым путём
  # apps/ — настольное приложение PDM (C057): сервер не пересобирается, exe кладёт шаг 6б
  OTHER="$(git -c core.quotepath=off diff --no-renames --name-only "$PREV" HEAD | grep -vE '^backend/(pwa|admin)/|^(docs|tools|pult|apps)/|^[^/]+\.md$' || true)"
  if [[ -n "$OTHER" ]]; then WHY="менялся не только вид: $(echo "$OTHER" | head -3 | tr '\n' ' ')"; else MODE=fast; fi
fi
# Приёмка с квитанцией впервые меняет требования к допустимому предыдущему писателю.
REPLAY_FIX=28bdc4eefbb93f5faf43ff1d4bee9724ff648bb9
REPLAY_BASE=9ec8b91fac8c252ec8396b9faf5e395dae120b17
REPLAY_SOURCE=backend/src/modules/supply/supply-receive-replay.ts
# Один подтверждаемый переход. Переупаковка образа требует новой сверки и нового pin.
REPLAY_RESERVE=cec3eb1bcfdd2584a43e124169fb09ad1fd4c0a5
REPLAY_RESERVE_IMAGE=sha256:83ea80b3268eae200bd3b445fd35d704fd02fdc873f47062d7e2039ea6e59ef5
if [[ -f "$REPLAY_SOURCE" ]] && ! git merge-base --is-ancestor "$REPLAY_FIX" HEAD; then
  echo "СТОП: совместимость писателя не подтверждается историей Git"; exit 1
fi
if git merge-base --is-ancestor "$REPLAY_FIX" HEAD; then
  if [[ -n "$PREV" ]] && git merge-base --is-ancestor "$REPLAY_FIX" "$PREV" 2>/dev/null; then
    WRITER=1
  else
    if [[ "$PREV" == "$REPLAY_RESERVE" ]]; then
      WRITER=1
    else
      MODE=full; PROTECTED=1; WHY="переход на квитанции приёмки требует совместимого резерва"
      if [[ "$PREV" != "$REPLAY_BASE" || ! "$RESERVE" =~ ^--receive-reserve=([a-f0-9]{40})@(sha256:[a-f0-9]{64})$ ]]; then
        echo "СТОП: нужен подтверждённый --receive-reserve для точного предыдущего v2.203"; exit 1
      fi
      RESERVE_COMMIT="${BASH_REMATCH[1]}"; RESERVE_IMAGE="${BASH_REMATCH[2]}"
      if [[ "$RESERVE_COMMIT" != "$REPLAY_RESERVE" || "$RESERVE_IMAGE" != "$REPLAY_RESERVE_IMAGE" ]] ||
         ! git cat-file -e "$RESERVE_COMMIT^{commit}" ||
         ! git diff --quiet "$RESERVE_COMMIT" HEAD -- backend/package.json backend/pnpm-lock.yaml; then
        echo "СТОП: код или зависимости совместимого резерва не подтверждены"; exit 1
      fi
    fi
  fi
fi
if [[ "$PROTECTED" == 0 && -n "$RESERVE" ]]; then echo "СТОП: резерв неприменим к этому переходу"; exit 1; fi
echo "== Путь: $([[ $MODE == fast ]] && echo 'быстрый (только экраны)' || echo полный)${WHY:+ — $WHY}"
[[ $DRY == 1 ]] && exit 0

# Ворота (RELEASE-GATE): незакоммиченное, push, tsc/юнит, импорты приложения, след дизайнера и full.
# --force-urgent — только когда сайт уже сломан: пропускает приёмку дизайнера и full, остальное — нет.
echo "== Ворота"
bash deploy/synology/preflight.sh $URGENT || exit 1
echo "== Версия: $(git log --oneline -1)"

check_release_space

# с этого момента версия сервера «неизвестна», пока проверка не пройдёт
TS="$(date +%Y%m%d%H%M%S)"   # имя копии backend.prev-$TS — откату передаётся точно
TMP="$(mktemp -d)"
MUTATED=0; VERIFIED=0; LOCKED=0; UNCERTAIN=0
COMMIT="$(git rev-parse HEAD)"
LOCK_ID="release-$TS-$RANDOM-$RANDOM"
REMOTE_ARCHIVE="/opt/data-core/.ha-operation/release.tgz"
cleanup_release() {
  RC=$?
  trap - EXIT
  if [[ $RC != 0 && $MUTATED == 1 && $VERIFIED == 0 && $UNCERTAIN == 0 ]]; then
    echo "ОТКАТ: ошибка выпуска, возвращаю предыдущий код и образ"
    if ! remote_script "DC_ROLLBACK_ROOT=/opt/data-core bash -s -- backend.prev-$TS" \
      '[[ "$(cat /opt/data-core/.ha-operation/owner)" == "'$LOCK_ID'" && -f /opt/data-core/.ha-operation/watch-held ]] || exit 1' \
      < deploy/synology/rollback.sh; then
      UNCERTAIN=1
      echo "ОТКАТ: СБОЙ — нужен ручной контроль сервера"
    fi
  fi
  if [[ "$LOCKED" == 1 ]]; then
    if [[ $UNCERTAIN == 1 ]]; then
      echo "СТОП: результат не подтверждён. Блокировка выпуска и старого моста сохранена до проверки."
    elif ! server_gate release "$LOCK_ID"; then
      echo "СТОП: проверить блокировку выпуска"; RC=1
    fi
  fi
  rm -rf "$TMP"
  exit "$RC"
}
trap cleanup_release EXIT
server_gate acquire-release "$LOCK_ID" "$SITE" "$ACTION" || exit 1
LOCKED=1
PINNED_PREV="$("${SSH[@]}" 'cd /opt/data-core && { if test -f .release-commit; then cat .release-commit; elif test -f .receive-replay-recovery; then cat .receive-replay-recovery; fi; }')"
[[ "$PINNED_PREV" == "$PREV" ]] || { echo "СТОП: пока шли проверки, сервер сменил выпуск"; exit 1; }
if [[ "$SITE" == office ]]; then
  office_backup "$LOCK_ID" || { echo "СТОП: защищённая офисная копия не подтверждена"; exit 1; }
  check_release_space
fi
# версия приложения — последний коммит, менявший backend/pwa (выкладка без правок приложения не просит «Обновить»)
# n — номер версии: число коммитов, менявших приложение (растёт с каждым обновлением; показ «v1.n»)
PWA_N="$(git rev-list --count "$COMMIT" -- backend/pwa)"
# показ: v1.1…v1.999, затем v2.1…v2.999, v3.1… (просьба пользователя 2026-11-16)
ver_label() { local n=$1; if (( n < 1000 )); then echo "1.$n"; else echo "$(( 2 + (n - 1000) / 999 )).$(( (n - 1000) % 999 + 1 ))"; fi; }
PWA_L="$(ver_label "$PWA_N")"
# b — последний коммит серверного кода: по нему два сервера сверяют версию перед переключением (C045 🔴3)
SRV_HASH="$(git log -1 --format=%h "$COMMIT" -- backend/src backend/package.json backend/Dockerfile docker-compose.prod.yml)"
PWA_VER="$(git log -1 --format='{"v":"%h","n":'"$PWA_N"',"b":"'"$SRV_HASH"'","date":"%cI"}' "$COMMIT" -- backend/pwa)"
PWA_HASH="$(git log -1 --format=%h "$COMMIT" -- backend/pwa)"
git -c core.autocrlf=false archive --format=tar.gz -o "$TMP/release.tgz" --add-virtual-file="backend/pwa/version.json:$PWA_VER" "$COMMIT" backend docker-compose.prod.yml deploy
DIGEST="$(sha256sum "$TMP/release.tgz" | cut -d ' ' -f1)"
scp "${SSH_OPTS[@]}" "$TMP/release.tgz" "$VM:$REMOTE_ARCHIVE"
"${SSH[@]}" "echo '$DIGEST  $REMOTE_ARCHIVE' | sha256sum -c -"
# Резервируем неизменяемую пару образ/код до первой замены; чужие прошлые копии не перезаписываем.
if [[ $PROTECTED == 1 ]]; then
  RESERVE_N="$(git rev-list --count "$RESERVE_COMMIT" -- backend/pwa)"
  RESERVE_BACKEND="$(git log -1 --format=%h "$RESERVE_COMMIT" -- backend/src backend/package.json backend/Dockerfile docker-compose.prod.yml)"
  RESERVE_VER="$(git log -1 --format='{"v":"%h","n":'"$RESERVE_N"',"b":"'"$RESERVE_BACKEND"'","date":"%cI"}' "$RESERVE_COMMIT" -- backend/pwa)"
  git -c core.autocrlf=false archive --format=tar.gz -o "$TMP/receive-reserve.tgz" --add-virtual-file="backend/pwa/version.json:$RESERVE_VER" "$RESERVE_COMMIT" backend
  RESERVE_DIGEST="$(sha256sum "$TMP/receive-reserve.tgz" | cut -d ' ' -f1)"
  REMOTE_RESERVE="/opt/data-core/.ha-operation/receive-reserve.tgz"
  scp "${SSH_OPTS[@]}" "$TMP/receive-reserve.tgz" "$VM:$REMOTE_RESERVE"
  remote_script "bash -s -- $TS $REPLAY_BASE $RESERVE_COMMIT $RESERVE_IMAGE $RESERVE_DIGEST $REMOTE_ARCHIVE $REMOTE_RESERVE" \
    "" $'cd /opt/data-core\nprepare_receive_reserve "$@"' < deploy/synology/receive-reserve.sh ||
    { echo "СТОП: совместимый резерв не подготовлен, приложение не менялось"; exit 1; }
else
  remote_script "TS=$TS MODE=$MODE WRITER=$WRITER EXPECTED=$PINNED_PREV bash -s" <<'EOS'
set -euo pipefail; cd /opt/data-core
test ! -e backend.prev-$TS; test ! -e .rollback-$TS
OLD="$(cat .release-commit 2>/dev/null || cat .receive-replay-recovery 2>/dev/null || true)"
IMAGE="$(docker inspect -f '{{.Image}}' datacore-backend)"
RECOVERY=0
if [[ "$WRITER" == 1 ]]; then
  [[ "$OLD" == "$EXPECTED" && "$(cat .receive-replay-writer 2>/dev/null)" == "$OLD $IMAGE" ]] ||
    { echo "СТОП: предыдущий писатель не соответствует проверенным SHA и ID образа"; exit 1; }
  [[ ! -f .receive-replay-recovery ]] || RECOVERY=1
fi
[[ "$IMAGE" =~ ^sha256:[0-9a-f]{64}$ ]]
docker image inspect "$IMAGE" >/dev/null
docker tag "$IMAGE" datacore-backend:prev
printf 'image=%s\nrelease=%s\nmode=%s\nreceive_replay=%s\nrecovery_state=%s\n' "$IMAGE" "$OLD" "$MODE" "$WRITER" "$RECOVERY" > .rollback-$TS
[[ "$WRITER" != 1 ]] || touch .receive-replay-epoch
EOS
fi

if [[ $MODE == fast ]]; then
  if [[ "$SITE" == home ]]; then
  echo "== 1. Бэкап: копия базы моложе суток — пропуск, иначе бэкап"
  remote_script "bash -s" <<'BACKUP'
cd /opt/data-core && if find /var/lib/datacore/backups -maxdepth 1 -name "mongo-*" -mmin -1440 2>/dev/null | grep -q .; then echo "свежая копия базы есть — без бэкапа"; elif bash deploy/synology/backup.sh >/tmp/dc-backup.log 2>&1; then tail -1 /tmp/dc-backup.log; else echo "СТОП: бэкап не прошёл:"; tail -5 /tmp/dc-backup.log; exit 1; fi
BACKUP
  fi
  echo "== 2. Экраны: архив pwa+admin → обновление на месте в примонтированных папках (без сборки и перезапуска)"
  # sync-dir.sh едет в том же архиве (на VM нет rsync; своя копия скрипта — независимо от версии deploy/ на сервере)
  MUTATED=1
  # папки обновляются на месте (их держит привязка контейнера); version.json — последним, чтобы приложение не закэшировало смесь
  remote_script "TS=$TS bash -s" <<'EOS'
set -e; R=/tmp/dc-scr-$TS; mkdir -p $R; tar -xzf /opt/data-core/.ha-operation/release.tgz -C $R backend/pwa backend/admin deploy/synology/sync-dir.sh; cd /opt/data-core
# ВЫКЛАДКА-404: контейнер должен видеть ту же папку экранов, что на диске (тот же inode); иначе — пересоздать до замены
for d in pwa admin; do
  host=$(stat -c %i backend/$d); inside=$(docker exec datacore-backend stat -c %i /app/$d 2>/dev/null || echo нет)
  if [ "$host" != "$inside" ]; then echo "привязка /app/$d устарела ($inside ≠ $host) — пересоздаю контейнер"; docker compose -f docker-compose.prod.yml up -d --no-deps --force-recreate backend >/dev/null; break; fi
done
cp -a backend backend.prev-$TS
rm -f .release-commit .receive-replay-recovery
bash $R/deploy/synology/sync-dir.sh $R/backend/pwa backend/pwa --skip version.json
bash $R/deploy/synology/sync-dir.sh $R/backend/admin backend/admin
cp $R/backend/pwa/version.json backend/pwa/version.json
rm -rf $R; echo "экраны заменены, откат: deploy/synology/rollback.sh backend.prev-$TS --screens-only"
EOS
else
if [[ "$SITE" == home ]]; then
  echo "== 1. Бэкап базы на VM"
remote_script "bash -s" <<'BACKUP'
cd /opt/data-core && if bash deploy/synology/backup.sh >/tmp/dc-backup.log 2>&1; then tail -1 /tmp/dc-backup.log; else echo "СТОП: бэкап не прошёл:"; tail -5 /tmp/dc-backup.log; exit 1; fi
BACKUP
fi

echo "== 2. Архив и замена файлов (старые → *.prev-<время>)"
MUTATED=1
remote_script "TS=$TS PROTECTED=$PROTECTED bash -s" <<'EOS'
set -e; R=/tmp/dc-rel-$TS; mkdir -p $R; tar -xzf /opt/data-core/.ha-operation/release.tgz -C $R
cp /opt/data-core/deploy/synology/.env $R/deploy/synology/.env 2>/dev/null || true
cd /opt/data-core
test -d $R/backend; test -d $R/deploy; test -f $R/docker-compose.prod.yml
if [[ $PROTECTED == 0 ]]; then
  cp -a backend backend.prev-$TS; cp -a deploy deploy.prev-$TS; cp -p docker-compose.prod.yml docker-compose.prod.yml.prev-$TS
else
  test -d backend.prev-$TS && test -d deploy.prev-$TS && test -f docker-compose.prod.yml.prev-$TS && grep -qx reserve_format=1 .rollback-$TS
fi
rm -f .release-commit .receive-replay-recovery
mv backend backend.replacing-$TS; mv deploy deploy.replacing-$TS
mv $R/backend backend; mv $R/deploy deploy; cp $R/docker-compose.prod.yml docker-compose.prod.yml; rm -rf $R; echo "заменено, откат: deploy/synology/rollback.sh backend.prev-$TS"
EOS

echo "== 3. Сборка и перезапуск backend (mongo не трогаем)"
remote_script "WRITER=$WRITER PROTECTED=$PROTECTED bash -s" <<'EOS'
set -euo pipefail; cd /opt/data-core
docker compose -f docker-compose.prod.yml build backend >/tmp/dc-build.log 2>&1
tail -2 /tmp/dc-build.log
if [[ "$WRITER" == 1 || "$PROTECTED" == 1 ]]; then
  # У backend есть build без image. Compose также перечисляет образы Mongo его зависимостей.
  PROJECT="$(docker compose -f docker-compose.prod.yml config | sed -n 's/^name: //p')"
  [[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]]
  NAME="$PROJECT-backend"
  NAMES="$(docker compose -f docker-compose.prod.yml config --images backend)"
  [[ "$(grep -Fxc "$NAME" <<<"$NAMES")" == 1 ]]
  IMAGE="$(docker image inspect -f '{{.Id}}' "$NAME")"
  [[ "$IMAGE" =~ ^sha256:[a-f0-9]{64}$ ]]
  printf '%s\n' "$IMAGE" > .ha-operation/expected-writer-image
fi
docker compose -f docker-compose.prod.yml up -d --no-deps --force-recreate backend
EOS
# 2026-11-10 (ВЫКЛАДКА-404): --force-recreate обязателен. Образ не менялся (выложено только приложение/доки) → без него контейнер
# не пересоздаётся и держит привязку к backend.replacing-$TS (папка удаляется ниже) → следующий быстрый путь кладёт экраны мимо → /app 404.

# 2026-10-24: кэш сборки Docker копился с каждой выкладкой (42 ГБ) — держим не больше 10 ГБ (2026-10-30: по времени разрослось до 55 ГБ)
"${SSH[@]}" 'docker builder prune -f --max-used-space 10GB >/dev/null 2>&1; docker image prune -f >/dev/null 2>&1' || true
fi
# старые копии: по имени (в нём время выкладки), не по дате папки — mv/cp -a сохраняют старую mtime; держим 9 каждого вида
"${SSH[@]}" 'cd /opt/data-core && for k in backend.prev deploy.prev docker-compose.prod.yml.prev; do ls -1d $k-* 2>/dev/null | sort -r | tail -n +10 | xargs -r rm -rf; done' || true

echo "== 4. Проверка"
remote_script "bash -s" >"$TMP/smoke-result" <<'SMOKE'
  for i in $(seq 1 30); do s=$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3001/api/health/ready); [ "$s" = 200 ] && break; sleep 3; done
  echo "data-core /api/health/ready: $s"; echo "/app/: $(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3001/app/)"; echo "/admin/: $(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3001/admin/)"
  echo "kppdf :3000: $(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3000/)"; docker ps --format "{{.Names}} {{.Status}}" | grep -E "datacore|kppdf"
  echo "место после выкладки: $(df -h /var/lib/datacore | tail -1)"
  # А2 (2026-10-26): смоук оболочки — каждый файл 200 и быстрее 3 с; иначе строка «СБОЙ»
  # холодный старт медленный: до трёх попыток с паузой, иначе ложный откат здорового релиза
  for try in 1 2 3; do bad=0; for u in /api/health /app/index.html /app/main.js /app/ui/base.css /app/ui/panels.css /app/version.json /admin/index.html; do
    r=$(curl --max-time 10 -s -o /dev/null -w "%{http_code} %{time_total}" http://127.0.0.1:3001$u); c=${r% *}; t=${r#* }
    if [ "$c" != 200 ] || awk "BEGIN{exit !($t>3)}"; then [ "$try" = 3 ] && echo "СБОЙ $u: $r"; bad=1; fi; done
    [ $bad = 0 ] && break; sleep 5; done
  [ $bad = 0 ] && echo "смоук: 7 из 7 в норме" || echo "смоук: есть сбои — смотреть выше"
SMOKE
CHECK="$(cat "$TMP/smoke-result")"
echo "$CHECK"
remote_script "bash -s" >"$TMP/version-result" <<'VERSION_CHECK'
curl --max-time 10 -fsS http://127.0.0.1:3001/app/version.json
VERSION_CHECK
VERSION="$(cat "$TMP/version-result")"
if [[ "$VERSION" != "$PWA_VER" ]]; then
  CHECK+=$'\nСБОЙ: version.json не соответствует выложенному коду'
fi
# Только искусственный fail для проверок на явно разрешённом тестовом хосте.
if [[ "${RG_TEST_FAIL:-0}" == 1 ]]; then
  [[ "${RG_TEST_ALLOWED:-0}" == 1 ]] || { echo "СТОП: RG_TEST_FAIL разрешён только на тестовом хосте"; exit 1; }
  CHECK+=$'\nСБОЙ: искусственный тест отката'
fi
if ! grep -q 'ready: 200' <<<"$CHECK" || ! grep -q '/app/: 200' <<<"$CHECK" || ! grep -q 'смоук: 7 из 7' <<<"$CHECK" || grep -q 'СБОЙ' <<<"$CHECK"; then
  echo "СТОП: проверка не прошла, возвращаю прошлую версию"
  exit 1
fi
# проверка прошла — запомнить версию сервера (следующая выкладка сравнит с ней)
remote_script "CHECK_WRITER=$((WRITER || PROTECTED)) MODE=$MODE TS=$TS bash -s -- '$REMOTE_ARCHIVE' '$COMMIT' '$DIGEST' '$PWA_HASH'" <<'EOS'
set -euo pipefail; cd /opt/data-core
if [[ "$CHECK_WRITER" == 1 ]]; then
  if [[ "$MODE" == fast ]]; then
    IMAGE="$(sed -n 's/^image=//p' ".rollback-$TS")"
  else
    IMAGE="$(cat .ha-operation/expected-writer-image)"
  fi
  [[ "$IMAGE" =~ ^sha256:[a-f0-9]{64}$ && "$(docker inspect -f '{{.Image}}' datacore-backend)" == "$IMAGE" ]] ||
    { echo "СТОП: запущенный образ не совпал с ожидаемым после выпуска"; exit 1; }
fi
source deploy/ha/switch/release-artifact.sh
publish_artifact /opt/data-core "$1" "$2" "$3" "$4"
if [[ "$CHECK_WRITER" == 1 ]]; then
  printf '%s %s\n' "$2" "$IMAGE" > .ha-operation/receive-writer
  mv .ha-operation/receive-writer .receive-replay-writer
  rm -f .receive-replay-recovery
fi
rotate_artifacts /opt/data-core || true
EOS
VERIFIED=1
if [[ $MODE == full ]]; then
  "${SSH[@]}" "rm -rf /opt/data-core/backend.replacing-$TS /opt/data-core/deploy.replacing-$TS" || true
fi

if [[ $DATA == 1 ]]; then
  echo "== 5. Данные (в контейнере datacore-backend, его MONGO_URI)"
  "${SSH[@]}" 'mkdir -p /tmp/dc-scripts /tmp/dc-orders'
  scp "${SSH_OPTS[@]}" backend/scripts/import-orders-xlsx.js backend/scripts/add-our-company.js backend/scripts/order-archive-write.js "$VM:/tmp/dc-scripts/"
  scp "${SSH_OPTS[@]}" "$ORDERS_DIR"/*.xlsx "$VM:/tmp/dc-orders/"
  "${SSH[@]}" 'set -eo pipefail; docker exec datacore-backend mkdir -p /app/scripts /tmp/orders
    docker cp /tmp/dc-scripts/. datacore-backend:/app/scripts/; docker cp /tmp/dc-orders/. datacore-backend:/tmp/orders/
    echo "-- наша компания «Спортсет» и её заказы"; docker exec -w /app datacore-backend node scripts/add-our-company.js --name Спортсет --key СПОРТСЕТ --apply | tail -3
    echo "-- заказы из Excel (+фото)"; docker exec -w /app datacore-backend node scripts/import-orders-xlsx.js /tmp/orders --photos --apply | tail -6
    docker exec datacore-backend rm -rf /tmp/orders; rm -rf /tmp/dc-orders /tmp/dc-scripts'
fi

if [[ $DROP == 1 ]]; then
  echo "== 6. Архивные таблицы: выгрузка в файлы и удаление"
  scp "${SSH_OPTS[@]}" backend/scripts/drop-archive-collections.js "$VM:/tmp/drop-archive-collections.js"
  "${SSH[@]}" 'set -e; D=/var/lib/datacore/backups/archive-$(date +%Y-%m-%d); docker exec datacore-backend mkdir -p /app/scripts
    docker cp /tmp/drop-archive-collections.js datacore-backend:/app/scripts/
    docker exec -w /app -e OUT_DIR=/tmp/archive-export datacore-backend node scripts/drop-archive-collections.js --apply
    mkdir -p $D; docker cp datacore-backend:/tmp/archive-export/. $D/; docker exec datacore-backend rm -rf /tmp/archive-export; ls -la $D | tail -6; rm -f /tmp/drop-archive-collections.js'
fi
echo "== 6б. Приложение «Загрузка из PDM» (C057; сбой не валит выкладку)"
# Версия — <Version> в csproj. На сервере такой версии нет → собрать на этом ПК (.NET 8 SDK) и положить в контейнер:
# /app/uploads/apps/pdm-loader/<версия>/DataCore.PdmLoader.exe + meta.json. Админ скачивает в админке «Приложения».
APP_VER="$(sed -n 's:.*<Version>\([0-9][0-9.]*\)</Version>.*:\1:p' apps/pdm-loader/DataCore.PdmLoader.csproj 2>/dev/null | head -1)"
APP_DIR="/app/uploads/apps/pdm-loader/$APP_VER"
if [[ ! "$APP_VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then echo "версия приложения не найдена в csproj — пропуск"
elif "${SSH[@]}" "docker exec datacore-backend test -f $APP_DIR/DataCore.PdmLoader.exe" 2>/dev/null; then echo "на сайте уже v$APP_VER — пропуск"
elif ! command -v dotnet >/dev/null 2>&1; then echo "на этом ПК нет .NET 8 SDK — приложение v$APP_VER не выложено (сайт не затронут)"
# 2026-11-10: готовый out/<версия> (exe + meta.json) не пересобираем — exe мог быть запущен у пользователя (файл занят → сборка падала)
elif { [[ -f "apps/pdm-loader/out/$APP_VER/DataCore.PdmLoader.exe" && -f "apps/pdm-loader/out/$APP_VER/meta.json" ]] || powershell.exe -NoProfile -ExecutionPolicy Bypass -File apps/pdm-loader/publish.ps1 > "$TMP/pdm-publish.log" 2>&1; } \
  && scp "${SSH_OPTS[@]}" "apps/pdm-loader/out/$APP_VER/DataCore.PdmLoader.exe" "apps/pdm-loader/out/$APP_VER/meta.json" "$VM:/tmp/" \
  && "${SSH[@]}" "set -e; docker exec datacore-backend mkdir -p $APP_DIR; docker cp /tmp/DataCore.PdmLoader.exe datacore-backend:$APP_DIR/; docker cp /tmp/meta.json datacore-backend:$APP_DIR/; rm -f /tmp/DataCore.PdmLoader.exe /tmp/meta.json"; then
  echo "приложение v$APP_VER выложено — админка → «Приложения» → «Скачать»"
else echo "приложение v$APP_VER не выложено (сайт не затронут), журнал сборки: $TMP/pdm-publish.log"; tail -5 "$TMP/pdm-publish.log" 2>/dev/null || true
fi

echo "== 7. История проекта (импорт в devlog; сбой не валит выкладку)"
# полный вывод — в файл: в нём список «можно удалить» (сверено с сервером), по нему Claude делает git rm архива
mkdir -p tools/logs && node backend/scripts/devlog-import.js prod --apply > tools/logs/devlog-sync-last.txt 2>&1 \
  && tail -15 tools/logs/devlog-sync-last.txt || echo "импорт истории не прошёл — выкладка не затронута (tools/logs/devlog-sync-last.txt)"

echo "== Готово. Публично: https://kppdf-crm.ru/db/app/"
# пользователь сверяет с меню приложения («v1.N») — то ли он видит (просьба 2026-10-25)
echo "== Версия приложения: v$PWA_L (коммит $(git log -1 --format=%h -- backend/pwa)), сервер — $(git log --oneline -1 | cut -c1-60)"
TAG="release-v$PWA_L-$(git rev-parse --short "$COMMIT")"
if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  [[ "$(git rev-list -1 "$TAG")" == "$COMMIT" ]] || { echo "СТОП: тег выпуска уже указывает на другой коммит"; exit 1; }
else
  git tag "$TAG" "$COMMIT"
fi
git push origin "refs/tags/$TAG"
echo "ГОТОВО v$PWA_L — health 200; смоук 7/7; версия $PWA_HASH; тег $TAG"
