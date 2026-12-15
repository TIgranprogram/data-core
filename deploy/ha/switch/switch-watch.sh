#!/bin/bash
{ # C135: весь файл читается до запуска — выкладка, заменившая скрипт во время работы, не собьёт мост
# switch-watch.sh — хост-мост «Переключить сейчас» (HA-TWO-SERVERS, SW-4/SW-5). По образцу bundle-watch.sh.
# Cron пользователя деплоя раз в минуту, на КАЖДОМ из двух серверов:
#   * * * * * DATA_DIR=/var/lib/datacore bash /opt/data-core/deploy/ha/switch/switch-watch.sh
# Контейнер backend сам ничего на хосте не запускает: кнопка в админке кладёт файл
#   ${DATA_DIR}/switch/request   (id=…, kind=switch|emergency|refresh)
# мост его подхватывает и по шагам докладывает серверу: POST /api/control/switch/report с секретом из файла
#   ${DATA_DIR}/switch/secret    (chmod 600; backend в контейнере работает от root и читает его; в аргументах и логах секрета нет).
# Идемпотентен: нет заявки — тихо выходит; уже работает другой экземпляр (flock) — тихо выходит.
# set -x НЕ использовать: читается .env с паролями. Пароль Mongo в argv хоста не попадает (docker exec -e ИМЯ, значение из окружения).
#
# Настройки — в окружении cron или в ${DATA_DIR}/switch/bridge.env (его пишет SRV-ERP/setup-switch.sh):
#   HA_SELF                home|office (иначе из .env)         HA_PEER_SSH   user@host второго сервера
#   HA_PEER_HOST           hostname второго сервера (ОБЯЗАТЕЛЕН: защита от переключения «не на тот сервер»)
#   HA_PEER_PORT (22)      HA_PEER_KEY  ключ для передачи      HA_PEER_PROXY ProxyCommand (Sportin → VM через VPS :4222)
#   HA_PEER_SSH_WRAPPER (необязательно) — абсолютный исполняемый путь SSH-обёртки.
#   Для неё обязательны HA_PEER_HOST_KEY_ALIAS и HA_PEER_KNOWN_HOSTS с заранее закреплённым ключом.
#   HA_PEER_DC_DIR (/opt/data-core)  HA_PEER_DATA (/var/lib/datacore)  HA_PEER_API (http://127.0.0.1:3001)
#   HA_VPS_SSH root@vps    HA_VPS_KEY  ключ ТОЛЬКО для dc-switch   HA_API (http://127.0.0.1:3001)
#   HA_COUNT_COLLS  коллекции для сверки (по умолчанию 5 главных, локальные цели пропускаются)
# Порядок при kind=switch: проверка (в т.ч. сосед: hostname, HA_SELF, role=standby) → фото заранее (только недостающие, по SHA-256)
# → readonly (дальше не более 10 минут) → дамп → передача → досинхронизация фото → восстановление на втором
# (защищённый снимок до замены, сосед сразу становится standby) → сверка записей и health → второй главный
# → VPS (dc-switch, домен подтверждается `dc-switch status`) → цели копий вне дома выключаются здесь → этот standby+readonly.
# kind=refresh проверяет владельца на VPS, готовит принятый архив и собирает образ до паузы.
# На запасном выполняется операция со страховочным снимком, откатом и проверкой до фиксации.
# Локальный cron сообщает о маршрутах VPS и защищает вернувшийся старый главный.
set -uo pipefail
umask 077

DATA_DIR="${DATA_DIR:-/var/lib/datacore}"
DC_DIR="${DC_DIR:-/opt/data-core}"
SW_DIR="${HA_SWITCH_DIR_HOST:-${DATA_DIR}/switch}"
HELPERS="$(cd "$(dirname "$0")" && pwd)"
. "$HELPERS/release-artifact.sh" || exit 1
# Проверяем до heartbeat и захвата request. Пока права неверны, мост не заявляет о готовности.
switch_queue_dir "$SW_DIR" check || exit 1
CONF="${HA_BRIDGE_ENV:-${SW_DIR}/bridge.env}"
# shellcheck disable=SC1090
[[ -f "$CONF" ]] && . "$CONF"

REQ="${SW_DIR}/request"
SECRET_FILE="${SW_DIR}/secret"
CURRENT="${SW_DIR}/current"
LOG="${SW_DIR}/switch.log"
API="${HA_API:-http://127.0.0.1:3001}"
PEER_DC="${HA_PEER_DC_DIR:-/opt/data-core}"
PEER_DATA="${HA_PEER_DATA:-/var/lib/datacore}"
PEER_API="${HA_PEER_API:-http://127.0.0.1:3001}"
COLLS="$(replicated_count_collections "${HA_COUNT_COLLS:-}")" || { echo 'Некорректный список контрольных коллекций HA.' >&2; exit 1; }
# таймауты шагов, секунд; всё время в режиме «только чтение» ограничено RO_BUDGET (10 минут)
T_SSH="${T_SSH:-30}"; T_DUMP="${T_DUMP:-300}"; T_RESTORE="${T_RESTORE:-300}"; T_PHOTOS="${T_PHOTOS:-3600}"; T_PHOTOS_RO="${T_PHOTOS_RO:-120}"
T_VERIFY="${T_VERIFY:-120}"; T_VPS="${T_VPS:-60}"; T_REPORT="${T_REPORT:-15}"; T_CODE="${T_CODE:-600}"
RO_BUDGET="${RO_BUDGET:-600}"
PEER_INFO_EVERY="${PEER_INFO_EVERY:-60}"

# Строгий транспорт проверяется до heartbeat и захвата заявки.
PEER_SSH_BIN=ssh
PEER_OPTS=(-o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=4)
PEER_ALIAS_PATTERN='^([a-zA-Z0-9][a-zA-Z0-9.-]*|\[[a-zA-Z0-9.:-]+\]:[0-9]+)$'
if [[ -n "${HA_PEER_SSH_WRAPPER:-}" ]]; then
  if [[ ! "$HA_PEER_SSH_WRAPPER" =~ ^/[a-zA-Z0-9._/-]+$ || ! -f "$HA_PEER_SSH_WRAPPER" || ! -x "$HA_PEER_SSH_WRAPPER" ||
        ! "${HA_PEER_HOST_KEY_ALIAS:-}" =~ $PEER_ALIAS_PATTERN ||
        "${HA_PEER_KEY:-}" != /* || ! -f "$HA_PEER_KEY" || ! -r "$HA_PEER_KEY" ||
        ! "${HA_PEER_KNOWN_HOSTS:-}" =~ ^/[a-zA-Z0-9._/-]+$ || ! -f "$HA_PEER_KNOWN_HOSTS" || ! -r "$HA_PEER_KNOWN_HOSTS" ]] ||
      ! ssh-keygen -F "$HA_PEER_HOST_KEY_ALIAS" -f "$HA_PEER_KNOWN_HOSTS" >/dev/null 2>&1; then
    printf '%s\n' 'СТОП: для SSH-обёртки моста нужны исполняемый путь, ключ передачи и заранее закреплённый ключ соседа.' >&2
    exit 1
  fi
  PEER_SSH_BIN="$HA_PEER_SSH_WRAPPER"
  PEER_OPTS+=(-F /dev/null -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o IdentitiesOnly=yes
    -o "HostKeyAlias=$HA_PEER_HOST_KEY_ALIAS" -o "UserKnownHostsFile=$HA_PEER_KNOWN_HOSTS"
    -o GlobalKnownHostsFile=/dev/null -o KnownHostsCommand=none -o VerifyHostKeyDNS=no -o CheckHostIP=no)
elif [[ -n "${HA_PEER_HOST_KEY_ALIAS:-}" || -n "${HA_PEER_KNOWN_HOSTS:-}" ]]; then
  printf '%s\n' 'СТОП: для закрепления SSH-ключа соседа нужна обёртка моста.' >&2
  exit 1
else
  PEER_OPTS+=(-o StrictHostKeyChecking=accept-new)
  [[ -n "${HA_PEER_PROXY:-}" ]] && PEER_OPTS+=(-o "UserKnownHostsFile=${SW_DIR}/known_hosts")
fi
[[ -n "${HA_PEER_PROXY:-}" ]] && PEER_OPTS+=(-o "ProxyCommand=$HA_PEER_PROXY")
[[ -n "${HA_PEER_KEY:-}" ]] && PEER_OPTS+=(-i "$HA_PEER_KEY")
[[ -n "${HA_PEER_PORT:-}" ]] && PEER_OPTS+=(-p "$HA_PEER_PORT")
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
L() { printf '%s %s\n' "$(now)" "$*" >> "$LOG"; }
# строка → JSON-строка (без python/node на хосте)
jstr() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr '\t' ' ' | sed -e ':a;N;$!ba;s/\n/\\n/g'; }
envval() { grep -m1 "^$1=" "$DC_DIR/.env" 2>/dev/null | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'\$//"; }

: >> "$LOG"; chmod 600 "$LOG" 2>/dev/null || true
if [[ $(wc -l < "$LOG") -gt 2000 ]]; then tail -n 1000 "$LOG" > "${LOG}.old" && mv -f "${LOG}.old" "$LOG"; fi

# секрет для отчётов: создаём один раз; права 600 (контейнер читает его от root)
if [[ ! -s "$SECRET_FILE" ]]; then
  head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > "${SECRET_FILE}.tmp" && mv -f "${SECRET_FILE}.tmp" "$SECRET_FILE"
fi
chmod 600 "$SECRET_FILE" 2>/dev/null || true
SECRET="$(tr -d '\n' < "$SECRET_FILE")"
touch "${SW_DIR}/alive"; chmod 644 "${SW_DIR}/alive" 2>/dev/null || true

SELF="${HA_SELF:-$(envval HA_SELF)}"
case "$SELF" in home) PEER_NAME=office ;; office) PEER_NAME=home ;; *) exit 0 ;; esac   # механизм выключен

exec 9>"${SW_DIR}/.lock"
flock -n 9 || exit 0

# ---------- ssh/vps ----------
VPS_OPTS=(-o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o StrictHostKeyChecking=accept-new)
[[ -n "${HA_VPS_KEY:-}" ]] && VPS_OPTS+=(-i "$HA_VPS_KEY")
peer() { local t="$1"; shift; timeout "$t" "$PEER_SSH_BIN" "${PEER_OPTS[@]}" "$HA_PEER_SSH" "$@"; }
vps() { timeout "$T_VPS" ssh "${VPS_OPTS[@]}" "$HA_VPS_SSH" "$@"; }
# переменные для скриптов, выполняемых на втором сервере (обычные, не экспортируемые)
peer_vars() { printf 'DC=%q PD=%q PAPI=%q EXPECT_HOST=%q EXPECT_SELF=%q; ' "$PEER_DC" "$PEER_DATA" "$PEER_API" "${HA_PEER_HOST:-}" "$PEER_NAME"; }

# ---------- отчёты серверу ----------
LAST_REPLY=""; LAST_ERR=""
post_report() {
  local attempts="${2:-3}" hf rf code i; hf="$(mktemp)" || return 1; rf="$(mktemp)" || return 1
  printf 'X-Switch-Secret: %s\n' "$SECRET" > "$hf"
  for ((i=1; i<=attempts; i++)); do
    code="$(curl -sS -m "$T_REPORT" -o "$rf" -w '%{http_code}' -H @"$hf" -H 'Content-Type: application/json' -d "$1" "$API/api/control/switch/report" 2>>"$LOG")"
    [[ "$code" == 200 ]] && { LAST_REPLY="$(cat "$rf")"; rm -f "$hf" "$rf"; return 0; }
    LAST_ERR="код ${code:-нет ответа}: $(sed -n 's/.*"message"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$rf" 2>/dev/null | head -c 200)"
    L "отчёт не принят ($LAST_ERR), попытка $i"
    [[ "$code" == 409 ]] && break   # работа чужая или завершена — повтор не поможет
    if (( i < attempts )); then sleep 3; fi
  done
  rm -f "$hf" "$rf"; return 1
}
# понятная причина отказа (C135): 403 — секрет/HA_SELF, 409 — работа уже не эта, иначе — сервер не ответил
report_why() {
  case "$LAST_ERR" in
    "код 403"*) echo "Сервер отклонил отчёт моста: неверный секрет или HA_SELF ($LAST_ERR)." ;;
    "код 409"*) echo "Сервер считает эту работу завершённой или чужой: мост, похоже, запустил её повторно ($LAST_ERR)." ;;
    *) echo "Сервер не ответил на отчёт моста ($LAST_ERR)." ;;
  esac
}
terminal_report() {
  local body="$1"
  post_report "$body" "${2:-3}" && return 0
  [[ "$LAST_ERR" == 'код 409'* ]] && post_report '{"id":"peer"}' || return 1
  printf '%s' "$LAST_REPLY" | docker exec -i datacore-backend node -e '
    const q=JSON.parse(process.argv[1]), d=JSON.parse(require("fs").readFileSync(0,"utf8"));
    const match=d.ok===true && d.job?.id===q.id && d.job.state===q.state &&
      (!q.role || q.role===d.role) && (!q.mode || q.mode===d.mode);
    process.exit(match?0:1)' "$body"
}
# report ID STEP STATE [ПРЕДУПРЕЖДЕНИЕ/ОШИБКА] [EXTRA-JSON-ФРАГМЕНТ]
report() {
  local attempts=3
  # Возврат записи требует свежего владельца при каждой попытке.
  if [[ "$KIND" == refresh && ( "$3" == failed || ( "$3" == running && "${5:-}" == '"mode":"normal"' ) ) ]]; then
    attempts=1
  fi
  local b="{\"id\":\"$1\",\"step\":\"$2\",\"state\":\"$3\""
  [[ -n "${4:-}" ]] && b+=",\"error\":\"$(jstr "$4")\""
  [[ -n "${5:-}" ]] && b+=",$5"
  b+='}'
  if [[ "$3" == done || "$3" == failed ]]; then
    printf 'phase=terminal\nid=%s\nkind=%s\nbody=%s\n' "$1" "$KIND" "$b" > "$CURRENT.new" && mv -f "$CURRENT.new" "$CURRENT" || return 1
    if terminal_report "$b" "$attempts"; then rm -f "$CURRENT"; return 0; fi
    return 1
  fi
  post_report "$b" "$attempts"
}
# то же на втором сервере: его секрет читаем там же, тело идёт через stdin
DONE_REPLY_JS='const d=JSON.parse(require("fs").readFileSync(0,"utf8"));process.exit(d.ok===true&&d.role==="main"&&d.mode==="normal"&&d.job?.id===process.argv[1]&&d.job.state==="done"?0:1)'
read -r -d '' PEER_REPORT_SH <<'E'
set -eu
S=$(cat "$PD/switch/secret"); H=$(mktemp); R=$(mktemp)
trap 'rm -f "$H" "$R"' EXIT
printf 'X-Switch-Secret: %s\n' "$S" > "$H"
B=$(cat)
send() { curl -sS -m 15 -o "$R" -w '%{http_code}' -H @"$H" -H 'Content-Type: application/json' -d "$1" "$PAPI/api/control/switch/report"; }
c=$(send "$B")
if [ -z "$VERIFY_DONE" ]; then [ "$c" = 200 ]; exit; fi
# Доставка могла пройти до разрыва связи. 409 сам по себе не подтверждает именно нашу работу.
if [ "$c" = 409 ]; then c=$(send '{"id":"peer"}'); fi
[ "$c" = 200 ] || exit 1
docker exec -i datacore-backend node -e "$DONE_JS" "$VERIFY_DONE" < "$R"
E
peer_report() {
  printf '%s' "$1" | peer "$T_SSH" "$(peer_vars)VERIFY_DONE=$(printf '%q' "${2:-}") DONE_JS=$(printf '%q' "$DONE_REPLY_JS"); $PEER_REPORT_SH"
}

# ---------- Mongo (пароль не в argv: docker exec -e ИМЯ берёт значение из окружения) ----------
LOCAL_CREDS() {
  MONGO_ROOT_USER="$(envval MONGO_ROOT_USER)"; MONGO_ROOT_PASSWORD="$(envval MONGO_ROOT_PASSWORD)"
  MONGO_ROOT_USER="${MONGO_ROOT_USER:-root}"; export MONGO_ROOT_USER MONGO_ROOT_PASSWORD
}
DX='docker exec -e MONGO_ROOT_USER -e MONGO_ROOT_PASSWORD'
MONGO_AUTH='-u "$MONGO_ROOT_USER" -p "$MONGO_ROOT_PASSWORD" --authenticationDatabase admin'
COUNTS_SH="$DX -e COLLS datacore-mongo sh -c 'mongo --quiet $MONGO_AUTH datacore --eval \"var cs=\\\"\$COLLS\\\".split(\\\" \\\"); print(cs.map(function(c){return c+\\\"=\\\"+db.getCollection(c).count()}).join(\\\",\\\"))\"'"
counts_local() { COLLS="$COLLS" timeout "$(cap "$T_VERIFY")" bash -c "$COUNTS_SH" </dev/null; }
counts_peer() { peer "$(cap "$T_VERIFY")" "$(peer_vars)cd \"\$DC\" && set -a && . ./.env && set +a && export COLLS=$(printf '%q' "$COLLS"); $COUNTS_SH" </dev/null; }
DUMP_MONGO_CMD="mongodump --quiet $MONGO_AUTH --db datacore --excludeCollection backuptargets --archive --gzip"
dump_local() { timeout "$(cap "$T_DUMP")" $DX datacore-mongo sh -c "$DUMP_MONGO_CMD" </dev/null; }
# Выключаем внешние копии прежнего главного. Новый главный сохраняет свои локальные цели.
targets_off() { timeout "$T_VERIFY" bash -c "$DX datacore-mongo sh -c 'mongo --quiet $MONGO_AUTH datacore --eval \"var r=db.backuptargets.updateMany({_id:{\\\$ne:\\\"settings\\\"}},{\\\$set:{enabled:false}}); print(r.matchedCount)\"'" >>"$LOG" 2>&1; }

# ---------- скрипты, выполняемые НА втором сервере ----------
read -r -d '' CHECK_SH <<'E'
set -uo pipefail
cd "$DC" 2>/dev/null && set -a && . ./.env && set +a || { echo "На втором сервере нет $DC/.env."; exit 20; }
[ -n "$EXPECT_HOST" ] && [ "$(hostname)" = "$EXPECT_HOST" ] || { echo "Второй сервер называется не $EXPECT_HOST: это не тот сервер. Восстановление отменено."; exit 21; }
[ "${HA_SELF:-}" = "$EXPECT_SELF" ] || { echo "На втором сервере в .env HA_SELF не равен $EXPECT_SELF. Восстановление отменено."; exit 22; }
[[ ! -d "$DC/.ha-operation" || ( -n "${UPLOAD_OWNER:-}" && "$(cat "$DC/.ha-operation/owner" 2>/dev/null)" == "$UPLOAD_OWNER" ) ]] || { echo "Запасной занят выкладкой или требует проверки после прерванной операции."; exit 24; }
containers="$(docker ps --format '{{.Names}}')" || exit 24
! grep -Fxq kppdf-backend <<<"$containers" || { echo "На запасном CRM kppdf пишет в ту же базу. Восстановление отменено."; exit 25; }
R=$(docker exec -e MONGO_ROOT_USER -e MONGO_ROOT_PASSWORD datacore-mongo sh -c 'mongo --quiet -u "$MONGO_ROOT_USER" -p "$MONGO_ROOT_PASSWORD" --authenticationDatabase admin datacore --eval "var d=db.app_control_state.findOne({_id:\"switch\"}); print(d?d.role:\"\")"' 2>/dev/null | tr -d '[:space:]')
[ "$R" = standby ] || { echo "Второй сервер не запасной (role=${R:-нет}). Восстановление отменено."; exit 23; }
E
peer_health() { [[ "$(peer "$T_SSH" "curl -s -m 5 -o /dev/null -w '%{http_code}' $(printf '%q' "$PEER_API")/api/health/ready" 2>/dev/null)" == 200 ]]; }
# Версия приложения соседа: /app/version.json {"v":"hash","n":612} → «v1.612» (как в меню приложения); без n — хеш сборки.
# Нужна для C042-A5: backend не даёт переключиться, пока версии кода на серверах разные.
version_of() { local s n b; s="$(cat)"; n="$(sed -n 's/.*"n"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' <<<"$s" | head -n 1)"; b="$(sed -n 's/.*"b"[[:space:]]*:[[:space:]]*"\([0-9a-f]*\)".*/\1/p' <<<"$s" | head -n 1)"; if [[ -n "$n" ]]; then printf 'v%s%s' "$(if (( n < 1000 )); then echo "1.$n"; else echo "$(( 2 + (n - 1000) / 999 )).$(( (n - 1000) % 999 + 1 ))"; fi)" "${b:+ · $b}"; else sed -n 's/.*"v"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' <<<"$s" | head -n 1 | head -c 60; fi; }
# Если переключение прервано после повышения, снимаем только роль и job этой передачи.
held_by_switch() { printf 'test -f "$DC/.ha-operation/switch-ready" && test "$(cat "$DC/.ha-operation/owner")" = peer-%s' "$ID"; }
unlock_peer() {
  local cmd
  cmd="$(peer_vars)export DC; bash -s -- $(printf '%q' "$ID")"
  { cat "$HELPERS/release-artifact.sh"; printf '%s\n' 'if [[ -d "$DC/.ha-operation" ]]; then [[ -f "$DC/.ha-operation/switch-ready" ]] && release_operation_lock "$DC" "peer-$1"; fi'; } |
    peer "$T_SSH" "$cmd"
}
peer_cancel_switch() {
  [[ "$KIND" == switch && "$ID" =~ ^[a-f0-9]{6,32}$ ]] || return 0
  domain_now; [[ "$DOM" == "$SELF" ]] || return 1
  local cancel
  cancel='var r=db.app_control_state.updateOne({_id:"switch","job.id":"JOB_ID"},{$set:{role:"standby",mode:"readonly",job:null}}); assert.eq(r.matchedCount,1)'
  cancel="${cancel/JOB_ID/$ID}"
  peer "$T_SSH" "$(peer_vars) test \"\$(hostname)\" = \"\$EXPECT_HOST\" && $(held_by_switch) && docker exec datacore-mongo sh -c 'exec mongo --quiet -u \"\$MONGO_INITDB_ROOT_USERNAME\" -p \"\$MONGO_INITDB_ROOT_PASSWORD\" --authenticationDatabase admin datacore --eval \"\$1\"' sh $(printf '%q' "$cancel")" >>"$LOG" 2>&1 && unlock_peer
}
# сведения о втором сервере для экрана: версия, возраст копии, health
peer_info() {
  local ver="" copy="" healthy=false x
  if peer "$T_SSH" "$(peer_vars)test ! -d \"\$DC/.ha-operation\"" && peer_health; then
    healthy=true
    ver="$(peer "$T_SSH" "curl -s -m 5 $(printf '%q' "$PEER_API")/app/version.json" 2>/dev/null | version_of)"
  fi
  copy="$(peer "$T_SSH" "cat $(printf '%q' "$PEER_DATA")/switch/last-refresh 2>/dev/null" 2>/dev/null | head -n 1 | tr -dc '0-9TZ:.-')"
  x="\"healthy\":$healthy"
  [[ -n "$ver" ]] && x+=",\"version\":\"$(jstr "$ver")\""
  [[ -n "$copy" ]] && x+=",\"copyAt\":\"$copy\""
  post_report "{\"id\":\"peer\",\"peer\":{$x}}" || L "сведения о втором сервере не доставлены"
}

# ---------- домен ----------
# где сейчас домен по `dc-switch status`: home | office | пусто (VPS не ответил — неизвестно)
# Результат — в глобальных DOM и VPS_STATUS (без подоболочки, чтобы вызывающий видел оба).
VPS_STATUS=""; DOM=""
domain_now() {
  VPS_STATUS=""
  if [[ -n "${HA_VPS_SSH:-}" ]]; then VPS_STATUS="$(vps status 2>/dev/null)" || VPS_STATUS=""; fi
  DOM="$(sed -n 's/^domain=\(home\|office\) port=[0-9][0-9]*$/\1/p' <<<"$VPS_STATUS" | head -n 1)"
  [[ "$DOM" == home || "$DOM" == office ]] || DOM=""
  return 0
}
route_health() {
  if grep -Fxq "$1=up" <<<"$VPS_STATUS"; then echo true
  elif grep -Fxq "$1=down" <<<"$VPS_STATUS"; then echo false
  else echo null; fi
}
self_guard() {
  domain_now
  local owner=null
  [[ -z "$DOM" ]] || owner="\"$DOM\""
  post_report "{\"id\":\"peer\",\"domain\":{\"owner\":$owner,\"homeHealthy\":$(route_health home),\"officeHealthy\":$(route_health office),\"checkedAt\":\"$(now)\"}}" || return 0
  if [[ -n "$DOM" && "$DOM" != "$SELF" && "$LAST_REPLY" == *'"role":"main"'* ]]; then
    post_report '{"id":"self","role":"standby","mode":"readonly"}' || L "не удалось стать запасным: идёт работа?"
  fi
}
assert_source() {
  domain_now
  [[ "$DOM" == "$SELF" ]] && post_report '{"id":"peer"}' &&
    [[ "$LAST_REPLY" == *'"role":"main"'* && "$LAST_REPLY" == *"\"id\":\"$ID\""* ]] ||
    fail "$1" "Не подтверждены владелец домена, роль главного и текущая заявка. Операция остановлена."
}
# ---------- бюджет «только чтения» ----------
READONLY_AT=0
left() { echo $(( RO_BUDGET - ($(date +%s) - READONLY_AT) )); }
# таймаут шага не больше оставшегося бюджета (минимум 1 с)
cap() { local l; l=$(left); (( READONLY_AT == 0 )) && { echo "$1"; return; }; (( l < 1 )) && l=1; (( $1 < l )) && echo "$1" || echo "$l"; }
check_budget() { (( READONLY_AT == 0 )) || [[ $(left) -gt 0 ]] || fail "$1" "Больше 10 минут в режиме «только чтение»: переключение отменено, сайт снова пишет."; }

# ---------- провал и откат ----------
ID=""; KIND=""; RESTORE_STARTED=0; NOCODE=""
fail() {   # fail STEP "понятная причина"; вызывается, только когда домен точно НЕ у соседа
  local msg="$2"
  L "ОШИБКА [$1]: $msg"
  if [[ "$KIND" == refresh && "$ID" =~ ^[a-f0-9]{6,32}$ && -n "${HA_PEER_SSH:-}" ]]; then
    # Нереализованный candidate можно убрать только до stop/snapshot и при свободном хосте.
    peer "$T_SSH" "$(peer_vars)cd \"\$DC\" && test ! -d .ha-operation && test -f .ha-stage-$ID/prepared && test ! -e .ha-stage-$ID/old-version.json && rm -rf -- .ha-stage-$ID && docker image rm datacore-ha-candidate-$ID:local >/dev/null 2>&1" >>"$LOG" 2>&1 || true
  fi
  if [[ "$RESTORE_STARTED" == 1 ]]; then
    if [[ "$KIND" == switch ]]; then peer_cancel_switch || L "Проверить роль второго сервера"; fi
    post_report '{"id":"peer","peer":{"healthy":false}}' || true
  fi
  local extra=""
  if [[ "$KIND" == switch || "$KIND" == refresh ]]; then
    domain_now
    if [[ "$DOM" == "$PEER_NAME" ]]; then
      extra='"role":"standby","mode":"readonly"'
    elif [[ -z "$DOM" && "$READONLY_AT" != 0 ]]; then
      # База главного уже на паузе. Возвращать право записи можно лишь после ответа VPS.
      printf 'phase=ownership\nid=%s\nkind=%s\n' "$ID" "$KIND" > "$CURRENT.new" && mv -f "$CURRENT.new" "$CURRENT"
      L "Владелец неизвестен, режим записи определит следующий цикл"; exit 1
    fi
  fi
  report "$ID" "$1" failed "$msg" "$extra" || L "отчёт о провале не доставлен; мост заново проверит владельца при восстановлении"
  exit 1
}

run_step() {   # run_step STEP [ПРЕДУПРЕЖДЕНИЕ] — сообщить о шаге
  L "шаг: $1"; check_budget "$1"
  report "$ID" "$1" running "${2:-}" || fail "$1" "$(report_why)"
}
# Node работает от штатного пользователя backend внутри bind uploads.
upload_mount_check() {
  local data="$1" source
  source="$(docker inspect -f '{{range .Mounts}}{{if and (eq .Destination "/app/uploads") (eq .Type "bind") .RW}}{{.Source}}{{end}}{{end}}' datacore-backend)" || return 1
  [[ "$source" == "$data/uploads" ]]
}

read -r -d '' UPLOAD_PEER_SH <<'E'
set -eu
action=$1 id=$2 phase=$3 digest=$4 upload_js=$5 lock_wait=$6 direction=$7
[[ "$id" =~ ^[a-f0-9]{6,32}$ && "$phase" =~ ^photos(_pre)?$ && "$digest" =~ ^[a-f0-9]{64}$ && "$lock_wait" =~ ^[0-9]{1,2}$ ]]
case "$EXPECT_SELF" in home) expected_owner=office ;; office) expected_owner=home ;; *) exit 1 ;; esac
[[ "$direction" == "$expected_owner-$EXPECT_SELF" ]]
upload_mount_check "$PD"
case "$action" in
  plan)
    exec docker exec -i datacore-backend node -e "$upload_js" -- plan "$id" "$phase" "$digest" "$direction"
    ;;
  apply)
    upload_idle() {
      watch_release_idle "$PD/switch" &&
        [[ ! -e "$PD/switch/pending-terminal" && ! -L "$PD/switch/pending-terminal" ]]
    }
    upload_idle
    [[ -f "$PD/switch/.lock" && ! -L "$PD/switch/.lock" ]]
    UPLOAD_OWNER="uploads-$id"
    take_operation_lock "$DC" "$UPLOAD_OWNER"
    trap 'release_operation_lock "$DC" "$UPLOAD_OWNER" >/dev/null' EXIT
    trap 'exit 72' HUP INT TERM
    start=$SECONDS
    until hold_watch_lock "$DC" "$PD/switch" "$UPLOAD_OWNER"; do
      upload_idle && (( SECONDS - start < lock_wait )) || exit 1
      /bin/sleep 1
    done
    upload_idle
    ( eval "$CHECK_SCRIPT" ) </dev/null
    [[ "$(docker exec datacore-backend printenv HA_SELF </dev/null)" == "$EXPECT_SELF" ]]
    # Вложенный SSH не должен читать поток вложений.
    . "$PD/switch/bridge.env"
    vopts=(-n -o BatchMode=yes -o ConnectTimeout=5)
    [[ -z "${HA_VPS_KEY:-}" ]] || vopts+=(-i "$HA_VPS_KEY")
    out="$(timeout 20 ssh "${vopts[@]}" "${HA_VPS_SSH:?}" status)"
    grep -Eq "^domain=$expected_owner port=[0-9]+$" <<<"$out"
    # После прерывания запущенного Docker exec замок остаётся для оператора.
    trap 'trap - EXIT; exit 72' HUP INT TERM
    docker exec -i datacore-backend node -e "$upload_js" -- apply "$id" "$phase" "$digest" "$direction"
    release_operation_lock "$DC" "$UPLOAD_OWNER"
    trap - EXIT
    ;;
  *) exit 1 ;;
esac
E

sync_photos() (
  local phase="$1" limit="$2" started="$SECONDS" remaining temp checksum count reply upload_js upload_peer
  upload_js="$(cat "$HELPERS/transfer-uploads.cjs")" || return 1
  upload_peer="$(cat "$HELPERS/release-artifact.sh"; declare -f upload_mount_check; printf 'CHECK_SCRIPT=%q\n' "$CHECK_SH"; printf '%s\n' "$UPLOAD_PEER_SH")" || return 1
  # Аргументы передаются отдельно от stdin с содержимым. Ни пути, ни вывод
  # файловых операций в журнал не попадают.
  local prefix; prefix="$(peer_vars)export DC PD PAPI EXPECT_HOST EXPECT_SELF; bash -c $(peer_shell_quote "$upload_peer") c332-upload"
  umask 077
  temp="$(mktemp -d)" || return 1
  trap 'rm -f -- "$temp/snapshot" "$temp/manifest" "$temp/plan"; rmdir -- "$temp"' EXIT
  upload_mount_check "$DATA_DIR" || return 1
  remaining="$((limit - SECONDS + started))"
  (( remaining > 0 )) || return 1
  local snapshot=snapshot input=/dev/null
  if [[ -n "${3:-}" ]]; then snapshot=sealed-snapshot; input="$3"; fi
  timeout "$(cap "$remaining")" docker exec -i datacore-backend node -e "$upload_js" -- "$snapshot" <"$input" >"$temp/snapshot" || return 1
  read -r count < "$temp/snapshot" && [[ "$count" =~ ^[0-9]+$ ]] || return 1
  tail -n +2 "$temp/snapshot" > "$temp/manifest" || return 1
  checksum="$(head -c -1 "$temp/manifest" | sha256sum)" || return 1
  checksum="${checksum%% *}"; checksum="${checksum,,}"
  [[ "$checksum" =~ ^[a-f0-9]{64}$ ]] || return 1

  remaining="$((limit - SECONDS + started))"
  (( remaining > 0 )) || return 1
  local args="" arg
  for arg in "$ID" "$phase" "$checksum" "$upload_js"; do args+=" $(peer_shell_quote "$arg")"; done
  peer "$(cap "$remaining")" "$prefix plan $args 0 $SELF-$PEER_NAME" < "$temp/manifest" > "$temp/plan" || return 1
  remaining="$((limit - SECONDS + started))"
  (( remaining > 0 )) || return 1
  local lock_wait
  lock_wait="$(cap "$remaining")"
  (( lock_wait > 45 )) && lock_wait=45
  (( lock_wait > 3 )) && lock_wait=$((lock_wait - 3))
  reply="$(cat "$temp/manifest" "$temp/plan" |
    timeout "$(cap "$remaining")" docker exec -i datacore-backend node -e "$upload_js" -- send "$ID" "$phase" "$checksum" "$SELF-$PEER_NAME" |
    peer "$(cap "$remaining")" "$prefix apply $args $lock_wait $SELF-$PEER_NAME" && printf .)" || return 1
  [[ "$reply" == "HA-UPLOAD-V1 $ID $phase $checksum $SELF-$PEER_NAME $count"$'\n.' ]] || return 1
  L "вложения: этап $phase, сверено файлов $count"
)
# Единственный источник кода — неизменяемый архив принятого выпуска под блокировкой хоста.
COMMIT=""; DIGEST=""; PWA_HASH=""; MANIFEST=""
verify_pin() {
  local marker
  marker="$(cat "$DC_DIR/.release-commit")" &&
    [[ "$marker" == "$COMMIT" && "$(cat "$DC_DIR/.ha-releases/$COMMIT/manifest")" == "$MANIFEST" ]]
}
# Login shell SSH может быть /bin/sh. Аргументы передаём в обычных одинарных кавычках.
peer_shell_quote() { printf "'%s'" "${1//\'/\'\"\'\"\'}"; }
peer_pipeline() {
  local action=$1 scope=$2 mode=$3 counts=$4 t=$5
  local cmd loader digest reply expected arg
  digest="$(cat "$HELPERS/release-artifact.sh" "$HELPERS/standby-release.sh" | sha256sum)" || return 1
  loader="$(declare -f receive_standby_payload)" || return 1
  loader+=$'\nreceive_standby_payload "$@"'
  cmd="$(peer_vars)export DC PD PAPI EXPECT_HOST EXPECT_SELF; bash -c"
  for arg in "$loader" -- "${digest%% *}" "$action" "$ID" "$scope" "$COMMIT" "$DIGEST" "$PWA_HASH" "$mode" "$counts"; do
    cmd+=" $(peer_shell_quote "$arg")"
  done
  expected="$(standby_receipt "$action" "$ID" "$scope" "$COMMIT" "$DIGEST" "$PWA_HASH" "$mode")"
  reply="$(cat "$HELPERS/release-artifact.sh" "$HELPERS/standby-release.sh" | peer "$t" "$cmd" && printf .)" || return 1
  [[ "$reply" == "$expected"$'\n.' ]] || { echo 'Запасной не вернул точную квитанцию завершения.' >&2; return 1; }
}
prepare_code() {
  COMMIT="$(cat "$DC_DIR/.release-commit")" && [[ "$COMMIT" =~ ^[a-f0-9]{40}$ ]] || return 1
  local artifact="$DC_DIR/.ha-releases/$COMMIT" recorded
  MANIFEST="$(cat "$artifact/manifest")" || return 1
  read -r recorded DIGEST PWA_HASH <<<"$MANIFEST"
  [[ "$recorded" == "$COMMIT" && "$DIGEST" =~ ^[a-f0-9]{64}$ && "$PWA_HASH" =~ ^[a-f0-9]{4,40}$ ]] &&
    [[ "$(release_digest "$artifact/release.tgz")" == "$DIGEST" ]] && verify_pin || return 1
  peer "$T_CODE" "$(peer_vars)umask 077; cd \"\$DC\" && mkdir .ha-stage-$ID && cat > .ha-stage-$ID/release.tgz" < "$artifact/release.tgz" &&
    verify_pin && peer_pipeline stage both normal '' "$T_CODE" && verify_pin
}
transfer_dump() {
  local target receiver limit started verdict result receipt line status timeout_side=unconfirmed decoded_bytes=unknown
  target="$(printf '%q' "$PEER_DC")/.ha-stage-$ID"
  started=$SECONDS
  if [[ "$1" == data ]]; then
    peer "$T_SSH" "umask 077; mkdir $target" >/dev/null 2>&1 || {
      local mkdir_rc=$?
      [[ "$mkdir_rc" != 124 ]] || timeout_side=receiver_mkdir
      L "дамп $ID: receiver_mkdir_rc=$mkdir_rc elapsed_s=$((SECONDS - started)) timeout=$timeout_side validation=not_started"
      return 1
    }
  fi
  # Проверка gzip входит в прежний лимит приёмника; декодированный поток не сохраняется.
  receiver='umask 077
cat > "$1" || exit 74
bytes=$(gzip -dc -- "$1" | wc -c) || exit 66
(( bytes > 0 )) || exit 65
printf "HA-DUMP-V1 %s %d\n" "$2" "$bytes"'
  limit="$(cap "$T_DUMP")"
  result="$(
    local -a codes
    if dump_local 2>/dev/null |
        peer "$limit" "bash -o pipefail -c $(peer_shell_quote "$receiver") -- $target/incoming.archive.gz $ID" 2>/dev/null; then
      codes=("${PIPESTATUS[@]}")
    else
      codes=("${PIPESTATUS[@]}")
    fi
    printf '\n%s:%s' "${codes[@]}"
  )"
  status="${result##*$'\n'}"
  receipt="${result%$'\n'*}"
  line="${receipt%$'\n'}"
  case "${status#*:}" in
    0)
      verdict=missing_or_invalid_receipt
      if [[ "$receipt" == "$line"$'\n' && "$line" =~ ^HA-DUMP-V1\ $ID\ [1-9][0-9]*$ ]]; then
        verdict=valid_gzip
        decoded_bytes="${line##* }"
      fi ;;
    65) verdict=empty_gzip ;;
    66) verdict=invalid_gzip ;;
    74) verdict=receive_write_failed ;;
    *) verdict=unconfirmed ;;
  esac
  if [[ "$status" == 0:0 ]]; then timeout_side=none
  elif [[ "$status" == 124:124 ]]; then timeout_side=both
  elif [[ "${status%:*}" == 124 ]]; then timeout_side=source
  elif [[ "${status#*:}" == 124 ]]; then timeout_side=receiver
  fi
  L "дамп $ID: source_rc=${status%:*} receiver_rc=${status#*:} elapsed_s=$((SECONDS - started)) receiver_limit_s=$limit timeout=$timeout_side validation=$verdict decoded_bytes=$decoded_bytes"
  [[ "$status" == 0:0 && "$verdict" == valid_gzip ]]
}
# Refresh снимает один неизменяемый gzip под readonly, а передаёт уже в normal.
REFRESH_DUMP_DIR=""
REFRESH_DATA_TOKEN=""
REFRESH_APPLY_ISSUED=0
cleanup_refresh_data() {
  local target cleanup
  target="$(printf '%q' "$PEER_DC")/.ha-stage-$ID"
  cleanup='set -eu
d=$1
[[ -d "$d" && ! -L "$d" && -f "$d/.refresh-dump-owner" && ! -L "$d/.refresh-dump-owner" ]]
[[ "$(cat "$d/.refresh-dump-owner")" == "$2" ]]
[[ ! -e "$d/prepared" && ! -L "$d/prepared" && ! -e "$d/old-version.json" && ! -L "$d/old-version.json" ]]
entries=$(find "$d" -mindepth 1 -maxdepth 1 ! -name .refresh-dump-owner ! -name incoming.archive.gz -printf .)
[[ -z "$entries" ]]
file="$d/incoming.archive.gz"
if [[ -e "$file" || -L "$file" ]]; then
  [[ -f "$file" && ! -L "$file" ]] || exit 1
  actual=$(sha256sum -- "$file")
  [[ "${actual%% *}" == "$3" ]] || exit 1
  rm -- "$file"
fi
rm -- "$d/.refresh-dump-owner"
rmdir -- "$d"'
  peer "$T_SSH" "bash -c $(peer_shell_quote "$cleanup") -- $target $REFRESH_DATA_TOKEN $REFRESH_DUMP_SHA" </dev/null >/dev/null 2>&1 ||
    L "дамп $ID: собственная стадия или её отсутствие требуют подтверждения"
}
cleanup_bridge() {
  if [[ -n "$REFRESH_DATA_TOKEN" && "$REFRESH_APPLY_ISSUED" == 0 ]]; then
    cleanup_refresh_data
  fi
  if [[ -n "$REFRESH_DUMP_DIR" ]]; then
    rm -f -- "$REFRESH_DUMP_DIR/dump.gz" "$REFRESH_DUMP_DIR/uploads.seal" && rmdir -- "$REFRESH_DUMP_DIR" ||
      L "дамп $ID: временная защищённая папка требует проверки"
  fi
  release_operation_lock "$DC_DIR" "bridge-$ID"
}
capture_refresh_dump() {
  local archive="$1" limit="$2" rc meta
  limit="$(cap "$limit")"
  # Контроль gzip и SHA включён в один прежний таймаут дампа.
  (( limit > 1 )) || return 1
  meta="$(
    export DX DUMP_MONGO_CMD
    timeout -k 1 "$((limit - 1))" bash -o pipefail -c '
      set -eu
      set -o noclobber
      $DX datacore-mongo sh -c "$DUMP_MONGO_CMD" </dev/null > "$1"
      bytes=$(gzip -dc -- "$1" | wc -c)
      (( bytes > 0 ))
      digest=$(sha256sum -- "$1")
      chmod 400 -- "$1"
      printf "%s %s\n" "${digest%% *}" "$bytes"
    ' -- "$archive" 2>/dev/null
  )" || {
    rc=$?
    L "дамп $ID: local_capture_rc=$rc limit_s=$limit validation=failed"
    return 1
  }
  [[ "$meta" =~ ^[a-f0-9]{64}\ [1-9][0-9]*$ ]] || return 1
  REFRESH_DUMP_SHA="${meta% *}"
  REFRESH_DUMP_BYTES="${meta##* }"
  L "дамп $ID: local_capture_rc=0 validation=valid_gzip decoded_bytes=$REFRESH_DUMP_BYTES"
}
capture_upload_seal() {
  local limit="$1" upload_js
  (( limit > 0 )) || return 1
  upload_mount_check "$DATA_DIR" || return 1
  upload_js="$(cat "$HELPERS/transfer-uploads.cjs")" || return 1
  timeout "$(cap "$limit")" docker exec -i datacore-backend node -e "$upload_js" -- seal </dev/null >"$REFRESH_DUMP_DIR/uploads.seal"
}
refresh_normal() {
  report "$ID" dump running "" '"mode":"normal"' &&
    docker exec -i datacore-backend node -e '
      try {
        const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
        if (d.ok === true && d.role === "main" && d.mode === "normal" && d.job?.id === process.argv[1]) process.exit(0);
      } catch {}
      process.exit(1);
    ' "$ID" <<<"$LAST_REPLY" >/dev/null 2>&1
}
send_refresh_dump() {
  local scope="$1" archive="$2" deadline="$3" target limit reply rc receiver
  target="$(printf '%q' "$PEER_DC")/.ha-stage-$ID"
  if [[ "$scope" == data ]]; then
    limit=$((deadline - SECONDS))
    (( limit > 0 )) || return 1
    (( limit <= T_SSH )) || limit="$T_SSH"
    REFRESH_DATA_TOKEN="${REFRESH_DUMP_DIR##*.}"
    [[ "$REFRESH_DATA_TOKEN" =~ ^[a-zA-Z0-9]{8}$ ]] || return 1
    peer "$limit" "umask 077; mkdir $target && printf '%s\n' $REFRESH_DATA_TOKEN > $target/.refresh-dump-owner" </dev/null >/dev/null 2>&1 || {
      rc=$?
      L "дамп $ID: receiver_mkdir_rc=$rc validation=not_started"
      return 1
    }
  fi
  receiver='set -eu
file=$1
[[ -d "${file%/*}" && ! -L "${file%/*}" && ! -e "$file" && ! -L "$file" ]] || exit 73
if [[ -n "${5:-}" ]]; then
  owner="${file%/*}/.refresh-dump-owner"
  [[ -f "$owner" && ! -L "$owner" && "$(cat "$owner")" == "$5" ]] || exit 73
fi
umask 077
part=$(mktemp -- "$file.part.XXXXXXXX") || exit 74
trap '\''rm -f -- "$part"'\'' EXIT
trap '\''exit 1'\'' HUP INT TERM
cat > "$part" || exit 74
actual=$(sha256sum -- "$part") || exit 66
[[ "${actual%% *}" == "$3" ]] || exit 66
ln -T -- "$part" "$file" || exit 73
printf "HA-DUMP-V2 %s %s %s\n" "$2" "$3" "$4"'
  limit=$((deadline - SECONDS))
  (( limit > 0 )) || return 1
  reply="$(peer "$limit" "bash -c $(peer_shell_quote "$receiver") -- $target/incoming.archive.gz $ID $REFRESH_DUMP_SHA $REFRESH_DUMP_BYTES $REFRESH_DATA_TOKEN" <"$archive" 2>/dev/null && printf .)" || {
    rc=$?
    L "дамп $ID: receiver_rc=$rc receiver_limit_s=$limit validation=unconfirmed"
    return 1
  }
  if [[ "$reply" != "HA-DUMP-V2 $ID $REFRESH_DUMP_SHA $REFRESH_DUMP_BYTES"$'
.' ]]; then
    L "дамп $ID: receiver_rc=0 validation=missing_or_invalid_receipt"
    return 1
  fi
  L "дамп $ID: receiver_rc=0 validation=verified_sha decoded_bytes=$REFRESH_DUMP_BYTES"
}
apply_standby() {
  local scope=$1 mode=$2 before=$3 limit=$4
  assert_source restore
  if [[ "$scope" == both ]]; then verify_pin || fail restore "Изменилась отметка принятого выпуска."; fi
  local result
  if ! result="$(peer_pipeline apply "$scope" "$mode" "$before" "$limit" 2>&1)"; then
    L "Восстановление: $result"
    if [[ "$result" == *'ОТКАТ НЕ ПОДТВЕРЖДЁН'* ]]; then
      fail restore "Откат запасного не подтверждён. Его код и снимок сохранены, активация заблокирована до проверки."
    fi
    fail restore "Запасной не подтвердил обновление. Подробности и результат отката в журнале моста."
  fi
}
verify_restored_peer() {
  local before=$1 after
  after="$(counts_peer)" || fail verify "Не удалось посчитать записи на втором сервере."
  L "записей после: $after"
  [[ "$before" == "$after" ]] || fail verify "Число записей не совпало: здесь $before, там $after."
  peer_health || fail verify "Второй сервер не отвечает на health."
}
# после подтверждённой смены домена: сосед главный, здесь цели копий выключаем, роль здесь standby+readonly
finish_switched() {
  LOCAL_CREDS
  local ok=0 i note=""
  printf 'phase=switched\nid=%s\nkind=switch\n' "$ID" > "$CURRENT.new" && mv -f "$CURRENT.new" "$CURRENT" || exit 1
  if ! peer_report "{\"id\":\"$ID\",\"step\":\"finish\",\"state\":\"done\",\"role\":\"main\",\"mode\":\"normal\"}" "$ID" >>"$LOG" 2>&1; then
    L "Домен переключён. Новый главный пока не подтвердил завершение этой работы; захват сохранён до повторного отчёта."
    exit 1
  fi
  unlock_peer || { L "Не удалось снять захват на новом главном; подтверждение повторит следующий цикл"; exit 1; }
  if ! targets_off; then note="Цели копий вне дома на этом сервере выключить не удалось: выключите вручную в админке."; L "$note"; fi
  for i in 1 2 3 4 5; do
    report "$ID" finish done "$note" '"role":"standby","mode":"readonly"' && { ok=1; break; }
    sleep 10
  done
  [[ $ok == 1 ]] || { L "Финальный отчёт ждёт подтверждения в следующем цикле"; exit 1; }
  L "переключение $ID завершено: главный — $PEER_NAME"
  exit 0
}

preflight_peer() {
  peer "$T_SSH" 'echo ok' >/dev/null 2>&1 || fail preflight "Второй сервер недоступен по ssh."
  [[ "$(peer "$T_SSH" 'docker inspect -f "{{.State.Running}}" datacore-mongo 2>/dev/null')" == true ]] || fail preflight "На втором сервере не запущена база (datacore-mongo)."
  local free; free="$(peer "$T_SSH" "df --output=avail -k $(printf '%q' "$PEER_DATA") | tail -n 1" 2>/dev/null | tr -dc 0-9)"
  [[ -n "$free" && "$free" -gt 1048576 ]] || fail preflight "На втором сервере меньше 1 ГБ свободного места."
  peer "$T_SSH" "test -w $(printf '%q' "$PEER_DATA")/switch" >/dev/null 2>&1 || fail preflight "Недоступна папка переключения на запасном."
  local why; why="$(peer "$T_SSH" "$(peer_vars)export DC PD PAPI EXPECT_HOST EXPECT_SELF; bash -s" <<<"$CHECK_SH" 2>&1)" || fail preflight "${why:-Проверка второго сервера не пройдена.}"
  peer_report '{"id":"peer"}' || fail preflight "Второй сервер не принимает отчёты: нет HA_SELF в .env или не запущен его мост."
}

# ---------- обычное переключение ----------
do_switch() {
  LOCAL_CREDS
  [[ -n "${HA_PEER_SSH:-}" && -n "${HA_VPS_SSH:-}" && -n "${HA_PEER_HOST:-}" ]] || fail preflight "Мост не настроен: нет HA_PEER_SSH, HA_PEER_HOST или HA_VPS_SSH (bridge.env)."
  local warn=""
  local names; names=$'\n'"$(docker ps --format '{{.Names}}' 2>/dev/null)"$'\n'
  [[ "$names" != *$'\nkppdf-backend\n'* ]] || fail preflight "CRM kppdf пишет на главном. Для согласованного переключения требуется отдельная остановка CRM."
  run_step preflight "$warn"
  assert_source preflight
  preflight_peer
  [[ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$API/api/health/ready")" == 200 ]] || fail preflight "Этот сервер не готов (health)."

  # основной объём фото уходит ДО «только чтения»: внутри него остаётся короткая досинхронизация
  run_step photos_pre
  sync_photos photos_pre "$T_PHOTOS" 2>/dev/null || fail photos_pre "Не удалось передать фото."

  assert_source readonly
  run_step readonly
  report "$ID" readonly running "" '"mode":"readonly"' || fail readonly "Не удалось включить режим «только чтение»."
  READONLY_AT=$(date +%s)
  sleep 5
  local before; before="$(counts_local)" || fail readonly "Не удалось посчитать записи на этом сервере."
  valid_replicated_counts "$COLLS" "$before" || fail readonly "Неполные контрольные счётчики главного."
  L "записей до: $before"

  run_step dump
  printf 'phase=restore\nkind=switch\nid=%s\n' "$ID" > "$CURRENT"
  RESTORE_STARTED=1   # с первого байта передачи сосед считается тронутым
  transfer_dump "${scope:-data}" || fail dump "Не удалось снять и передать базу."

  assert_source photos
  run_step photos
  sync_photos photos "$T_PHOTOS_RO" 2>/dev/null || fail photos "Не удалось досинхронизировать фото."

  run_step restore
  apply_standby data readonly "$before" "$(cap "$T_RESTORE")"

  run_step verify
  verify_restored_peer "$before"

  run_step promote
  assert_source promote
  peer "$T_SSH" "$(peer_vars)$(held_by_switch)" || fail promote "Захват запасного изменился перед повышением."
  peer_report "{\"id\":\"$ID\",\"step\":\"promote\",\"state\":\"running\",\"role\":\"main\",\"mode\":\"normal\"}" || fail promote "Второй сервер не стал главным."

  run_step vps
  assert_source vps
  peer "$T_SSH" "$(peer_vars)$(held_by_switch)" || fail vps "Захват запасного изменился перед переключением домена."
  printf 'phase=vps\nid=%s\n' "$ID" > "$CURRENT"   # домен может уже поменяться — до подтверждения откат решает `dc-switch status`
  vps "$PEER_NAME" >>"$LOG" 2>&1
  domain_now; case "$DOM" in
    "$PEER_NAME") ;;                                                     # домен у соседа — вперёд
    "$SELF") fail vps "VPS не переключил домен на $PEER_NAME. Домен остался на этом сервере." ;;
    *) L "VPS не подтвердил, где домен; откат не делаю, решит следующий цикл моста"; exit 1 ;;
  esac
  printf 'phase=switched\nid=%s\n' "$ID" > "$CURRENT"   # только после подтверждённой смены домена
  finish_switched
}

# ---------- обновить запасной (домен не трогаем) ----------
finish_refresh() {
  local ok=0 i
  for i in 1 2 3 4 5; do
    report "$ID" finish done "" '"mode":"normal"' && { ok=1; break; }
    sleep 10
  done
  [[ $ok == 1 ]] || { L "Финальный отчёт ждёт подтверждения в следующем цикле"; exit 1; }
  L "обновление $ID завершено: главный остался $SELF, домен не менялся"
  exit 0
}
do_refresh() {
  LOCAL_CREDS
  [[ -n "${HA_PEER_SSH:-}" && -n "${HA_PEER_HOST:-}" ]] || fail preflight "Мост не настроен: нет HA_PEER_SSH или HA_PEER_HOST (bridge.env)."
  local warn=""
  local names; names=$'\n'"$(docker ps --format '{{.Names}}' 2>/dev/null)"$'\n'
  [[ "$names" == *$'\nkppdf-backend\n'* ]] && warn="Предупреждение: CRM kppdf (kppdf-backend) запущена на этом сервере. Она не переключается и продолжит работать с этой базой."
  run_step preflight "$warn"
  assert_source preflight
  preflight_peer
  [[ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$API/api/health/ready")" == 200 ]] || fail preflight "Этот сервер не готов (health)."

  local scope=data
  if [[ "$NOCODE" != 0 ]]; then
    scope=both
    run_step code
    prepare_code >>"$LOG" 2>&1 || fail code "Не удалось проверить архив принятого выпуска или собрать образ запасного."
  fi
  run_step photos_pre
  sync_photos photos_pre "$T_PHOTOS" 2>/dev/null || fail photos_pre "Не удалось передать фото."

  local free
  free="$(df --output=avail -k -- "$SW_DIR" 2>/dev/null | tail -n 1 | tr -d '[:space:]')"
  [[ "$free" =~ ^[0-9]+$ && "$free" -gt 1048576 ]] || fail preflight "Недостаточно места для защищённого временного дампа."
  REFRESH_DUMP_DIR="$(mktemp -d -- "$SW_DIR/.refresh-dump-$ID.XXXXXXXX")" || fail preflight "Не удалось создать защищённую временную папку."
  local archive="$REFRESH_DUMP_DIR/dump.gz"
  [[ "$(stat -c %a -- "$REFRESH_DUMP_DIR")" == 700 ]] || fail preflight "Не подтверждены права временной папки."
  trap 'exit 1' HUP INT TERM

  assert_source readonly
  run_step readonly
  # После запроса readonly даже потеря ответа требует сверки владельца при восстановлении.
  printf 'phase=ownership\nid=%s\nkind=refresh\n' "$ID" > "$CURRENT.new" && mv -f -- "$CURRENT.new" "$CURRENT" ||
    fail readonly "Не удалось зафиксировать проверку владельца перед паузой записи."
  READONLY_AT=$(date +%s)
  report "$ID" readonly running "" '"mode":"readonly"' || fail readonly "Не удалось включить режим «только чтение»."
  sleep 5
  local before; before="$(counts_local)" || fail readonly "Не удалось посчитать записи на этом сервере."
  valid_replicated_counts "$COLLS" "$before" || fail readonly "Неполные контрольные счётчики главного."
  L "записей до: $before"

  run_step dump
  local dump_limit deadline
  dump_limit="$(cap "$T_DUMP")"
  deadline=$((SECONDS + dump_limit))
  capture_refresh_dump "$archive" "$dump_limit" || fail dump "Не удалось снять и проверить локальный дамп."
  capture_upload_seal "$((deadline - SECONDS))" 2>/dev/null || fail dump "Не удалось зафиксировать перечень вложений для дампа."
  assert_source dump
  refresh_normal || fail dump "Не подтверждён возврат главного в режим записи."
  READONLY_AT=0

  printf 'phase=restore\nkind=refresh\nid=%s\n' "$ID" > "$CURRENT.new" && mv -f -- "$CURRENT.new" "$CURRENT" ||
    fail dump "Не удалось записать этап операции."
  RESTORE_STARTED=1
  send_refresh_dump "$scope" "$archive" "$deadline" || fail dump "Не подтверждён приём проверенного дампа."

  assert_source photos
  run_step photos
  sync_photos photos "$T_PHOTOS_RO" "$REFRESH_DUMP_DIR/uploads.seal" 2>/dev/null ||
    fail photos "Не подтверждён перенос вложений по перечню на момент дампа."
  run_step restore
  REFRESH_APPLY_ISSUED=1
  apply_standby "$scope" normal "$before" "$((T_RESTORE * 3 + T_VERIFY + 120))"
  run_step verify
  verify_restored_peer "$before"
  peer "$T_SSH" "mkdir -p $(printf '%q' "$PEER_DATA")/switch && date -u +%Y-%m-%dT%H:%M:%SZ > $(printf '%q' "$PEER_DATA")/switch/last-refresh" \
    || fail verify "Не удалось записать время обновления на втором сервере."
  peer_info
  finish_refresh
}

# ---------- аварийный подъём ----------
do_emergency() {
  LOCAL_CREDS
  [[ -n "${HA_VPS_SSH:-}" ]] || fail preflight "Мост не настроен: нет HA_VPS_SSH (bridge.env)."
  run_step preflight
  { domain_now; [[ -n "$DOM" ]]; } || fail preflight "VPS не отвечает на dc-switch status: без него домен не переключить."
  # «основной мёртв» — по VPS: его туннель не отвечает (а не по ssh между серверами)
  [[ "$(route_health "$PEER_NAME")" == false ]] || fail preflight "Основной сервер отвечает на VPS. Используйте обычное переключение с него."
  # C045 🟡5: туннель лёг, а сам основной жив и пишет — это обрыв связи; второй главный дал бы две пишущие стороны
  if [[ -n "${HA_PEER_SSH:-}" ]] && peer_health; then fail preflight "Основной сервер жив (отвечает напрямую), не отвечает только связь с VPS. Это не авария: второй главный не включаю."; fi
  [[ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$API/api/health/ready")" == 200 ]] || fail preflight "Этот сервер не готов (health)."
  run_step vps
  domain_now
  [[ "$DOM" == "$PEER_NAME" && "$(route_health "$PEER_NAME")" == false ]] || fail vps "Владелец домена или состояние основного сервера изменились."
  printf 'phase=emergency\nid=%s\n' "$ID" > "$CURRENT"
  vps "$SELF" >>"$LOG" 2>&1
  domain_now
  case "$DOM" in
    "$SELF") ;;
    "$PEER_NAME") fail vps "VPS не переключил домен на этот сервер." ;;
    *) L "После аварийного запроса владелец неизвестен. Проверку повторит следующий цикл."; exit 1 ;;
  esac
  local note="Цели копий вне дома на этом сервере выключены (это копия): включите нужные вручную в админке."
  local i ok=0
  for i in 1 2 3 4 5; do report "$ID" finish done "$note" '"role":"main","mode":"normal"' && { ok=1; break; }; sleep 10; done
  [[ $ok == 1 ]] || { L "Финальный отчёт ждёт подтверждения в следующем цикле"; exit 1; }
  L "аварийный подъём $ID завершён: главный — $SELF (на последних данных)"
  exit 0
}

refresh_reported_state() {
  docker exec -i datacore-backend node -e '
    try {
      const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
      if (d.ok !== true || d.job?.id !== process.argv[1]) process.exit(1);
      if (!["main", "standby"].includes(d.role) || !["normal", "readonly"].includes(d.mode)) process.exit(1);
      if (!["queued", "running", "failed"].includes(d.job.state)) process.exit(1);
      console.log([d.job.state, d.role, d.mode].join(":"));
    } catch { process.exit(1); }
  ' "$ID" <<<"$LAST_REPLY" 2>/dev/null
}
retry_refresh_failure() {
  local state
  post_report '{"id":"peer"}' && state="$(refresh_reported_state)" || return 1
  domain_now
  if [[ "$DOM" != "$SELF" && "$DOM" != "$PEER_NAME" ]]; then
    L "Терминальный отчёт ждёт подтверждения владельца VPS"
    return 1
  fi
  if [[ "$DOM" == "$SELF" ]]; then
    [[ "$state" == failed:* ]] && return 0
    report "$ID" recovery failed "Операция остановлена. VPS подтвердил, что домен остался здесь."
    return
  fi
  if [[ "$state" != failed:* ]]; then
    report "$ID" recovery failed "Операция остановлена. Домен у соседа, этот сервер переведён в запасные." '"role":"standby","mode":"readonly"'
    return
  fi
  # Первый failed уже принят, поэтому он не может снова изменить роль через ID работы.
  if [[ "$state" != failed:standby:readonly ]]; then
    post_report '{"id":"self","role":"standby","mode":"readonly"}' 1 &&
      [[ "$(refresh_reported_state)" == failed:standby:readonly ]] || return 1
  fi
}

# ---------- после падения моста посреди работы ----------
if [[ -f "$CURRENT" ]]; then
  PHASE="$(sed -n 's/^phase=//p' "$CURRENT" | head -n 1)"; ID="$(sed -n 's/^id=//p' "$CURRENT" | head -n 1)"; KIND="$(sed -n 's/^kind=//p' "$CURRENT" | head -n 1)"
  L "найдена прерванная работа $ID (фаза ${PHASE:-?})"
  # После остановки самого моста его собственный захват можно освободить под .lock.
  # Блокировка операции на принимающей стороне снимается только её процессом.
  if [[ "$(cat "$DC_DIR/.ha-operation/owner" 2>/dev/null)" == "bridge-$ID" ]]; then
    release_operation_lock "$DC_DIR" "bridge-$ID" || exit 1
  fi
  case "$PHASE" in
    terminal)
      BODY="$(sed -n 's/^body=//p' "$CURRENT")"
      [[ -n "$BODY" ]] || exit 1
      if [[ "$KIND" == refresh && "$BODY" == *'"state":"failed"'* ]]; then
        # Задержавшийся отчёт не может использовать прежнего владельца.
        if retry_refresh_failure; then rm -f "$CURRENT"; fi
      elif terminal_report "$BODY"; then
        rm -f "$CURRENT"
      fi ;;
    ownership)
      domain_now
      if [[ "$DOM" == "$SELF" ]]; then
        if [[ "$KIND" == switch ]]; then peer_cancel_switch || true; fi
        report "$ID" recovery failed "Операция остановлена. VPS подтвердил, что домен остался здесь."
      elif [[ "$DOM" == "$PEER_NAME" ]]; then
        report "$ID" recovery failed "Операция остановлена. Домен у соседа, этот сервер переведён в запасные." '"role":"standby","mode":"readonly"'
      fi ;;
    switched|vps)
      KIND=switch
      domain_now; case "$DOM" in
        "$PEER_NAME") finish_switched ;;
        "$SELF") peer_cancel_switch; report "$ID" recovery failed "Мост прерван, домен остался на этом сервере." ;;
        *) L "Владелец домена неизвестен, жду подтверждения"; exit 0 ;;
      esac ;;
    emergency)
      domain_now
      if [[ "$DOM" == "$SELF" ]]; then report "$ID" finish done "" '"role":"main","mode":"normal"'
      elif [[ "$DOM" == "$PEER_NAME" ]]; then report "$ID" recovery failed "Аварийный подъём прерван, домен у основного сервера."; fi ;;
    *)
      if [[ "$KIND" == switch ]]; then peer_cancel_switch || true; fi
      report "$ID" recovery failed "Мост был прерван. Проверьте состояние второго сервера перед повтором." ;;
  esac
  [[ ! -f "$CURRENT" ]] || exit 0
fi

# вернувшийся старый главный — каждый цикл, и при старте
self_guard

# ---------- заявка ----------
if [[ ! -e "$REQ" ]]; then
  # тихо: раз в PEER_INFO_EVERY секунд обновляем сведения о втором сервере для экрана
  STAMP="${SW_DIR}/peer-info.stamp"
  if [[ -n "${HA_PEER_SSH:-}" ]]; then
    last="$(stat -c %Y "$STAMP" 2>/dev/null || echo 0)"
    if (( $(date +%s) - last >= PEER_INFO_EVERY )); then touch "$STAMP"; peer_info; fi
  fi
  exit 0
fi

ID="$(sed -n 's/^id=//p' "$REQ" | head -n 1)"; KIND="$(sed -n 's/^kind=//p' "$REQ" | head -n 1)"; NOCODE="$(sed -n 's/^code=//p' "$REQ" | head -n 1)"
[[ "$ID" =~ ^[0-9a-f]{6,32}$ ]] || { L "заявка с неверным id отброшена"; rm -f "$REQ"; exit 0; }
LAST_ID_FILE="${SW_DIR}/last-id"
[[ "$(cat "$LAST_ID_FILE" 2>/dev/null)" != "$ID" ]] || { rm -f "$REQ" || { L "Не удалось снять уже обработанную заявку $ID"; exit 1; }; exit 0; }
EXPIRES="$(sed -n 's/^expiresAt=//p' "$REQ" | head -n 1)"
printf 'phase=pre\nid=%s\nkind=%s\n' "$ID" "$KIND" > "$CURRENT.new" && mv -f "$CURRENT.new" "$CURRENT" || exit 1
printf '%s\n' "$ID" > "$LAST_ID_FILE" || exit 1
rm -f "$REQ" || { L "Не удалось снять заявку $ID после захвата"; exit 1; }
L "=== заявка $ID ($KIND) на $SELF ==="
if [[ -n "$EXPIRES" ]]; then
  until_ts="$(date -u -d "$EXPIRES" +%s)" && (( $(date -u +%s) < until_ts )) || fail preflight "Разрешённое окно расписания закончилось."
fi
take_operation_lock "$DC_DIR" "bridge-$ID" || fail preflight "Сервер занят выкладкой или восстановлением."
trap cleanup_bridge EXIT
case "$KIND" in
  switch) do_switch ;;
  emergency) do_emergency ;;
  refresh) do_refresh ;;
  *) fail preflight "Неизвестный тип заявки." ;;
esac
exit $?
}
