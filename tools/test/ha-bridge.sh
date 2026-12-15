#!/usr/bin/env bash
# Проверяем реальный switch-watch с изолированными API, двумя хостами и VPS.
# Логику самой команды на принимающем хосте проверяет ha-standby.sh.
set -euo pipefail
base="$(cd "$(dirname "$0")/../.." && pwd)"
lab="$(mktemp -d)"
trap 'rm -rf -- "$lab"' EXIT
if [[ "${C330_REAL_RSYNC:-0}" == 1 ]]; then
  export REAL_RSYNC="$(command -v rsync)"
  [[ -n "$REAL_RSYNC" ]] || exit 1
fi
export LAB="$lab" HOME="$lab/home" PATH="$lab/home/bin:$PATH"
mkdir -p "$HOME/bin"
export DC_DIR="$lab/source" DATA_DIR="$lab/data" HA_SWITCH_DIR_HOST="$lab/data/switch"
export HA_PEER_DC_DIR="$lab/peer" HA_PEER_DATA="$lab/peer-data" HA_API=http://mock HA_PEER_API=http://peer
export HA_PEER_SSH=mock-peer HA_PEER_HOST=peer-host HA_VPS_SSH=mock-vps HA_COUNT_COLLS="backuptargets users catalogitems catalogitems app_control_state auditlogs"
export PEER_INFO_EVERY=0 MSYS_NO_PATHCONV=1
mkdir -p "$DC_DIR" "$HA_PEER_DC_DIR" "$HA_SWITCH_DIR_HOST" "$DATA_DIR/uploads" "$HA_PEER_DATA/switch"
chmod 1777 "$HA_SWITCH_DIR_HOST"
# NTFS в Git Bash не хранит sticky-бит. Его поведение отдельно проверяет ha-owner.sh на Linux tmpfs.
case "$(uname -s)" in
  MSYS*|MINGW*)
    export NATIVE_STAT="$(command -v stat)"
    cat > "$HOME/bin/stat" <<'STUB'
#!/usr/bin/env bash
if [[ "$1" == -c && "$2" == '%u:%g:%a' && "${!#}" == "$HA_SWITCH_DIR_HOST" ]]; then
  printf '%s:%s:1777\n' "$(id -u)" "$(id -g)"; exit
fi
exec "$NATIVE_STAT" "$@"
STUB
    ;;
esac
printf mock > "$HA_PEER_DATA/switch/secret"
: > "$HA_PEER_DC_DIR/.env"
cat > "$lab/source-counts" <<'COUNTS'
users=9
salesorders=12
incomes=4
materials=8
stockmovements=15
supplyrequests=7
storageitems=5
productpassports=3
catalogitems=2
COUNTS
sed 's/^supplyrequests=.*/supplyrequests=1/' "$lab/source-counts" > "$lab/stale-counts"
cp "$lab/stale-counts" "$lab/peer-counts"
cat > "$HOME/bin/fixture-counts" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
file="$LAB/source-counts"
if [[ "${FIXTURE_PEER_QUERY:-}" == 1 ]]; then file="$LAB/peer-counts"; fi
read -r -a collections <<< "$COLLS"
expected="$(sed 's/=.*//' "$file" | LC_ALL=C sort)"
[[ "$(printf '%s\n' "${collections[@]}" | LC_ALL=C sort)" == "$expected" ]]
counts=()
for collection in "${collections[@]}"; do
  counts+=("$(grep -E "^$collection=[0-9]+$" "$file")")
done
(IFS=,; echo "${counts[*]}")
STUB
printf '#!/bin/bash\nexit 0\n' > "$HOME/bin/sleep"
case "$(uname -s)" in
  MSYS*|MINGW*) cp "$HOME/bin/sleep" "$HOME/bin/flock" ;;
esac
cat > "$HOME/bin/rsync" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == *'--ignore-existing'* && "$*" == *'/uploads/'* ]] || exit 90
if [[ -n "${REAL_RSYNC:-}" && -n "${C330_TEST_TRANSPORT:-}" ]]; then
  while [[ "${1:-}" != -e ]]; do shift; done
  "$REAL_RSYNC" --list-only --8-bit-output -e "$2" "mock-peer:$DATA_DIR/uploads/" | grep -q 'с пробелом'
fi
if [[ "${C330_TEST_RSYNC_WRITE:-0}" == 1 ]]; then
  rc=0; "$REAL_RSYNC" "$@" || rc=$?
  printf '%s\n' "$rc" >> "$LAB/photo-status"
  (( rc == 0 )) || exit "$rc"
fi
echo photos >> "$LAB/actions"
STUB
cat > "$HOME/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$*" in
  'exec -i datacore-backend node '*) shift 3; exec "$@" ;;
  'ps --format {{.Names}}') echo datacore-backend ;;
  *'mongodump '*)
    [[ "$*" == *' --excludeCollection backuptargets '* ]]
    case "$(cat "$LAB/dump-fault" 2>/dev/null || true)" in
      source) echo private-dump-error >&2; exit 7 ;;
      empty) gzip -c </dev/null ;;
      invalid) printf 'not gzip' ;;
      *) gzip -c "$LAB/source-counts" ;;
    esac ;;
  *'backuptargets.updateMany'*) echo 2 ;;
  *'cs.map('*) exec fixture-counts ;;
  *) echo "НЕОЖИДАННЫЙ docker: $*" >&2; exit 90 ;;
esac
STUB
cat > "$HOME/bin/curl" <<'STUB'
#!/usr/bin/env bash
set -eu
file='' body='' method=''
while (( $# )); do
  case "$1" in -o) file="$2"; shift 2 ;; -d) body="$2"; shift 2 ;; *) method="$1"; shift ;; esac
done
if [[ "$method" == http://mock/api/health/ready ]]; then echo -n 200; exit 0; fi
if [[ "$method" == http://peer/api/control/switch/report ]]; then
  echo "$body" >> "$LAB/peer-reports"
  if [[ "$body" == *'"role":"main"'* ]]; then echo main > "$LAB/peer-role"; fi
  rid="$(cat "$LAB/id")"; state=running
  if [[ "$body" == *'"state":"done"'* ]]; then
    [[ ! -f "$LAB/final-503" ]] || { echo -n 503; exit; }
    if [[ -e "$LAB/foreign-409" || -e "$LAB/same-409" ]]; then echo -n 409; exit; fi
    state=done
  elif [[ "$body" == '{"id":"peer"}' && -f "$LAB/foreign-409" ]]; then rid=bbbbbb; state=done
  elif [[ "$body" == '{"id":"peer"}' && -f "$LAB/same-409" ]]; then state=done; fi
  printf '{"ok":true,"role":"%s","mode":"normal","job":{"id":"%s","state":"%s"}}' "$(cat "$LAB/peer-role")" "$rid" "$state" > "$file"
  echo -n 200; exit
fi
[[ "$method" == http://mock/api/control/switch/report ]]
echo "$body" >> "$LAB/reports"
if [[ -f "$LAB/terminal-offline" && "$body" == *'"state":"failed"'* ]]; then echo -n 503; exit 0; fi
if [[ -f "$LAB/source-409" && "$body" == *'"state":"done"'* && "$body" == *'"role":"standby"'* ]]; then echo -n 409; exit; fi
if [[ -f "$LAB/source-409" && "$body" == '{"id":"peer"}' ]] && grep -Fxq phase=terminal "$HA_SWITCH_DIR_HOST/current" 2>/dev/null; then
  rid=bbbbbb
  if [[ -f "$LAB/source-same" ]]; then rid="$(cat "$LAB/id")"; echo standby > "$LAB/role"; fi
  printf '{"ok":true,"role":"standby","mode":"readonly","job":{"id":"%s","state":"done"}}' "$rid" > "$file"
  echo -n 200; exit
fi
if [[ "$body" == *'"role":"standby"'* ]]; then echo standby > "$LAB/role"; fi
if [[ "$body" == *'"role":"main"'* ]]; then echo main > "$LAB/role"; fi
if [[ "$body" == *'"mode":"readonly"'* ]]; then echo readonly > "$LAB/mode"; fi
if [[ "$body" == *'"mode":"normal"'* ]]; then echo normal > "$LAB/mode"; fi
if [[ "$body" == *'"state":"failed"'* && "$(cat "$LAB/role")" == main ]]; then
  cat "$LAB/mode" > "$LAB/mode-before-failed"
  echo normal > "$LAB/mode"
fi
printf '{"ok":true,"role":"%s","mode":"%s","job":{"id":"%s"}}' "$(cat "$LAB/role")" "$(cat "$LAB/mode")" "$(cat "$LAB/id")" > "$file"
echo -n 200
STUB
cat > "$HOME/bin/ssh" <<'STUB'
#!/usr/bin/env bash
set -eu
if [[ "${C330_TEST_RSYNC_WRITE:-0}" == 1 && "$*" == *'mock-peer $HOME/bin/rsync --server '* ]]; then
  while [[ "${1:-}" != mock-peer ]]; do shift; done
  shift; [[ "$1" == '$HOME/bin/rsync' && "$2" == --server && "${!#}" == "$HA_PEER_DATA/uploads/" ]]
  shift
  exec "$RSYNC_RUNUSER" -u nobody -- "$REAL_RSYNC" "$@"
fi
if [[ -n "${C330_TEST_TRANSPORT:-}" && "$*" == *'mock-peer rsync --server --sender '* ]]; then
  if [[ "$C330_TEST_TRANSPORT" == pinned ]]; then
    [[ "$*" == *'StrictHostKeyChecking=yes'* && "$*" != *accept-new* && "$*" == *'HostKeyAlias=peer.example'* &&
       "$*" == *'KnownHostsCommand=none'* && "$*" == *'VerifyHostKeyDNS=no'* ]]
  else
    printf '%s\n' "$@" | grep -Fxq "ProxyCommand=$HA_PEER_PROXY"
  fi
  while [[ "${1:-}" != mock-peer ]]; do shift; done
  shift; [[ "$1" == rsync ]]; shift
  exec "$REAL_RSYNC" "$@"
fi
cmd="${!#}"; n=$(( $# - 1 )); host="${!n}"
if [[ "$host" == mock-vps ]]; then
  case "$cmd" in
    status) owner="$(cat "$LAB/domain")"; [[ "$owner" != unknown ]] || exit 1
      printf 'domain=%s port=4201\nhome=up\noffice=up\n' "$owner" ;;
    home|office) [[ "$(cat "$LAB/peer-role")" == main ]]; echo "$cmd" > "$LAB/domain"; echo "vps-$cmd" >> "$LAB/actions" ;;
    *) exit 91 ;;
  esac; exit 0
fi
[[ "$host" == mock-peer ]]
case "$cmd" in
  *'export DC PD PAPI EXPECT_HOST EXPECT_SELF; bash -s')
    cat >/dev/null; [[ "$(cat "$LAB/peer-role")" == standby ]];;
  *'export DC; bash -s --'*) cat >/dev/null; rm -f "$LAB/hold" ;;
  *'test -f "$DC/.ha-operation/switch-ready"'*) [[ -f "$LAB/hold" ]] ;;
  *receive_standby_payload*)
    # Принимающая сторона моделируется отдельно от отправителя. Проверяем
    # принятые байты и аргументы, прежде чем менять состояние запасного.
    bash() {
      [[ $# == 12 && "$1" == -c && "$2" == *receive_standby_payload* && "$3" == -- ]]
      shift 3
      local hash=$1 action=$2 id=$3 scope=$4 commit=$5 archive_hash=$6 version=$7 mode=$8 counts=$9
      local received_hash fault receipt
      received_hash="$(sha256sum)"
      [[ "$hash" == "${received_hash%% *}" && "$id" == "$(cat "$LAB/id")" ]]
      [[ "$(cat "$LAB/domain")" == "$HA_SELF" && "$(cat "$LAB/peer-role")" == standby ]]
      if [[ "$scope" == both ]]; then
        [[ "$commit" == "$(cat "$DC_DIR/.release-commit")" && "$version" == 2222 ]]
        [[ "$archive_hash" == "$(sha256sum < "$LAB/copied-release" | cut -d' ' -f1)" ]]
      else
        [[ "$scope" == data && -z "$commit$archive_hash$version" ]]
      fi
      receipt="HA-STANDBY-V1 $action $id $scope $mode ${commit:--} ${archive_hash:--} ${version:--}"
      fault="$(cat "$LAB/$action-fault" 2>/dev/null || true)"
      case "$fault" in quiet) return 0 ;; esac
      if [[ "$action" == stage ]]; then
        [[ "$scope" == both && "$mode" == normal && -z "$counts" ]]
        echo "$id" > "$LAB/prepared"
        echo stage >> "$LAB/actions"
      else
        [[ "$action" == apply && ( "$mode" == normal || "$mode" == readonly ) ]]
        [[ "$(tr ',' '\n' <<< "$counts" | LC_ALL=C sort)" == "$(LC_ALL=C sort "$LAB/source-counts")" ]]
        cmp "$LAB/copied-dump" "$LAB/source-counts"
        if [[ "$scope" == both ]]; then [[ "$(cat "$LAB/prepared")" == "$id" ]]; fi
        if [[ "$fault" != stale ]]; then cp "$LAB/copied-dump" "$LAB/peer-counts"; fi
        if [[ "$mode" == readonly ]]; then touch "$LAB/hold"; fi
        echo restore >> "$LAB/actions"
      fi
      case "$fault" in
        wrong) printf '%s\n' "${receipt/$id/fffffe}" ;;
        duplicate) printf '%s\n' "$receipt" "$receipt" ;;
        stderr) printf '%s\n' "$receipt" >&2 ;;
        status) printf '%s\n' "$receipt"; return 7 ;;
        *) printf '%s\n' "$receipt" ;;
      esac
    }
    eval "$cmd" ;;
  *'mkdir .ha-stage-'*'/release.tgz'*)
    cat > "$LAB/copied-release"
    if [[ -f "$LAB/change-source" ]]; then echo 1111111111111111111111111111111111111111 > "$DC_DIR/.release-commit"; fi ;;
  *'S=$(cat '*)
    exec bash -c "$cmd" ;;
  *'test ! -d "$DC/.ha-operation"'*) [[ ! -f "$LAB/quarantine" ]] ;;
  *'EXPECT_HOST'*) # Допустимы только заранее известные операции.
    if [[ "$cmd" == *'cs.map('* ]]; then FIXTURE_PEER_QUERY=1 bash -c "$cmd"
    elif [[ "$cmd" == *'Восстановление отменено.'* ]]; then [[ "$(cat "$LAB/peer-role")" == standby ]]
    else echo "НЕОЖИДАННАЯ КОМАНДА peer_vars" >&2; exit 91; fi ;;
  *'/app/version.json'*) echo '{"v":"12345678","n":10,"b":"abcd1234"}' ;;
  *'/api/health/ready'*) echo 200 ;;
  *'/switch/last-refresh'*)
    if [[ "$cmd" == *'>'* ]]; then
      date -u +%Y-%m-%dT%H:%M:%SZ > "$LAB/published-last-refresh"
    else
      [[ ! -f "$LAB/published-last-refresh" ]] || cat "$LAB/published-last-refresh"
    fi ;;
  *'docker inspect -f'*) echo true ;;
  'echo ok') echo ok ;;
  *'command -v rsync'*) : ;;
  *'df --output=avail'*) echo 9999999 ;;
  *'incoming.archive.gz'*)
    case "$(cat "$LAB/dump-fault" 2>/dev/null || true)" in
      receiver|timeout)
        cat >/dev/null
        echo private-receiver-error >&2
        [[ "$(cat "$LAB/dump-fault")" != timeout ]] || exit 124
        exit 255 ;;
      quiet) cat >/dev/null; exit 0 ;;
      duplicate-receipt)
        cat >/dev/null
        printf 'HA-DUMP-V1 %s 1\nHA-DUMP-V1 %s 1\n' "$(cat "$LAB/id")" "$(cat "$LAB/id")"
        exit 0 ;;
    esac
    stage="$HA_PEER_DC_DIR/.ha-stage-$(cat "$LAB/id")"
    mkdir -p "$stage"
    sh -c "$cmd" || exit $?
    gzip -dc "$stage/incoming.archive.gz" > "$LAB/copied-dump"
    if [[ "${C330_TEST_RSYNC_WRITE:-0}" == 1 ]]; then
      printf late > "$DATA_DIR/uploads/shared/late"
      touch -t 200403040506 "$DATA_DIR/uploads/shared/late" "$DATA_DIR/uploads/shared"
    fi
    if [[ -f "$LAB/disappear" ]]; then echo unknown > "$LAB/domain"; fi ;;
  *'mkdir .ha-stage-'*|*'mkdir '*/.ha-stage-*)
    if [[ "$(cat "$LAB/dump-fault" 2>/dev/null || true)" == mkdir ]]; then
      echo private-mkdir-error >&2; exit 73
    fi ;;
  *'mkdir '*|'test -w '*) : ;;
  *) echo "НЕОЖИДАННАЯ КОМАНДА ssh: $cmd" >&2; exit 91 ;;
esac
STUB
chmod +x "$HOME/bin/"*
echo abc001 > "$lab/id"; echo main > "$lab/role"; echo standby > "$lab/peer-role"; : > "$lab/actions"
echo normal > "$lab/mode"
export HA_SELF=home
run_bridge() { bash "$base/deploy/ha/switch/switch-watch.sh"; }
queue() {
  echo "$1" > "$lab/id"
  printf 'id=%s\nkind=%s\n%s\n' "$1" "$2" "${3:-}" > "$HA_SWITCH_DIR_HOST/request"
}
assert_report() { grep -Fq "$1" "$lab/reports" || { cat "$lab/reports"; exit 1; }; }
echo unknown > "$lab/domain"; run_bridge; assert_report '"owner":null,"homeHealthy":null,"officeHealthy":null'
echo home > "$lab/domain"; run_bridge; assert_report '"owner":"home","homeHealthy":true,"officeHealthy":true'
touch "$lab/quarantine"; : > "$lab/reports"; run_bridge; assert_report '"healthy":false'; rm "$lab/quarantine"
echo 'PASS — свежий статус VPS, неизвестный ответ, изоляция запасного'
queue abc002 refresh 'expiresAt=2000-01-01T00:00:00Z'
touch "$lab/terminal-offline"; if run_bridge; then exit 1; fi
grep -Fxq 'phase=terminal' "$HA_SWITCH_DIR_HOST/current"
rm "$lab/terminal-offline"; run_bridge
[[ ! -e "$HA_SWITCH_DIR_HOST/current" && ! -s "$lab/actions" ]]
assert_report 'Разрешённое окно расписания закончилось.'
echo 'PASS — истёкший слот и доставка результата после восстановления API'
echo unknown > "$lab/domain"; queue abc003 refresh 'code=0'
if run_bridge; then exit 1; fi
assert_report 'Не подтверждены владелец домена'
[[ ! -s "$lab/actions" ]]
echo 'PASS — автоматическая заявка при неизвестном владельце'
# Поток pinned bytes проходит по тому же соединению, что на хосте; изменение marker
# в момент передачи обязано остановить работу до build/readonly/дампа.
source "$base/deploy/ha/switch/release-artifact.sh"
echo home > "$lab/domain"; echo accepted > "$lab/accepted"
sha="$(release_digest "$lab/accepted")"; commit=2222222222222222222222222222222222222222
publish_artifact "$DC_DIR" "$lab/accepted" "$commit" "$sha" 2222
touch "$lab/change-source"; queue abc006 refresh
if run_bridge; then exit 1; fi
[[ ! -s "$lab/actions" && "$(cat "$lab/copied-release")" == accepted ]]
assert_report 'Не удалось проверить архив принятого выпуска'
rm "$lab/change-source"; echo "$commit" > "$DC_DIR/.release-commit"
echo changed > "$lab/other"
if publish_artifact "$DC_DIR" "$lab/other" "$commit" "$(release_digest "$lab/other")" 2222; then exit 1; fi
[[ "$(release_digest "$DC_DIR/.ha-releases/$commit/release.tgz")" == "$sha" ]]
echo 'PASS — смена отметки источника при передаче и неизменяемость принятого архива'

reset_receipt_case() {
  echo home > "$lab/domain"; echo main > "$lab/role"; echo standby > "$lab/peer-role"
  echo normal > "$lab/mode"
  cp "$lab/stale-counts" "$lab/peer-counts"
  echo prior-refresh > "$lab/published-last-refresh"
  rm -f -- "$lab/prepared" "$lab/apply-fault" "$lab/stage-fault" "$lab/copied-dump" "$lab/dump-fault"
  : > "$lab/actions"; : > "$lab/reports"; : > "$lab/peer-reports"
}
assert_no_success() {
  if grep -Fq '"state":"done"' "$lab/reports" ||
     grep -Fq '"role":"main"' "$lab/peer-reports" ||
     grep -q '^vps-' "$lab/actions"; then
    cat "$lab/reports" "$lab/peer-reports" "$lab/actions"
    exit 1
  fi
  [[ "$(cat "$lab/published-last-refresh")" == prior-refresh && "$(cat "$lab/domain")" == home ]]
  [[ ! -e "$DC_DIR/.ha-operation" && ! -e "$HA_SWITCH_DIR_HOST/current" ]]
}

reset_receipt_case; echo quiet > "$lab/stage-fault"; queue abc100 refresh
if run_bridge; then exit 1; fi
assert_no_success
assert_report '"step":"code","state":"failed"'
[[ ! -e "$lab/copied-dump" && ! -e "$lab/prepared" ]]
echo 'PASS — stage с нулевым кодом без квитанции останавливает refresh до дампа'

dump_number=120
for fault in source receiver timeout empty invalid quiet duplicate-receipt mkdir; do
  reset_receipt_case
  echo "$fault" > "$lab/dump-fault"
  queue "abc$dump_number" refresh 'code=0'
  if run_bridge; then exit 1; fi
  assert_no_success
  assert_report '"mode":"readonly"'
  assert_report '"step":"dump","state":"failed"'
  [[ "$(cat "$lab/mode-before-failed")" == readonly && "$(cat "$lab/mode")" == normal ]]
  if grep -Fxq restore "$lab/actions"; then exit 1; fi
  log="$HA_SWITCH_DIR_HOST/switch.log"
  case "$fault" in
    source) grep -Fq "дамп abc$dump_number: source_rc=7 " "$log" ;;
    receiver) grep -Eq "дамп abc$dump_number: source_rc=0 receiver_rc=255 .*validation=unconfirmed" "$log" ;;
    timeout) grep -Eq "дамп abc$dump_number: source_rc=0 receiver_rc=124 .*timeout=receiver" "$log" ;;
    empty) grep -Eq "дамп abc$dump_number: source_rc=0 receiver_rc=65 .*validation=empty_gzip" "$log" ;;
    invalid) grep -Eq "дамп abc$dump_number: source_rc=0 receiver_rc=66 .*validation=invalid_gzip" "$log" ;;
    quiet|duplicate-receipt) grep -Eq "дамп abc$dump_number: source_rc=0 receiver_rc=0 .*validation=missing_or_invalid_receipt" "$log" ;;
    mkdir) grep -Eq "дамп abc$dump_number: receiver_mkdir_rc=73 .*validation=not_started" "$log" ;;
  esac
  if grep -Eq 'private-(dump|receiver|mkdir)-error|not gzip' "$log"; then exit 1; fi
  dump_number=$((dump_number + 1))
  echo "PASS — отказ дампа до восстановления: $fault"
done

fault_number=101
for fault in quiet wrong duplicate stderr status stale; do
  reset_receipt_case; echo "$fault" > "$lab/apply-fault"; queue "abc$fault_number" refresh 'code=0'
  if run_bridge; then exit 1; fi
  assert_no_success
  if [[ "$fault" == stale ]]; then
    assert_report '"step":"verify","state":"failed"'
    assert_report 'Число записей не совпало'
    grep -Fxq restore "$lab/actions"
    cmp "$lab/stale-counts" "$lab/peer-counts"
  else
    assert_report '"step":"restore","state":"failed"'
  fi
  fault_number=$((fault_number + 1))
  echo "PASS — refresh отклонён, last-refresh без изменений: $fault"
done

reset_receipt_case; echo stale > "$lab/apply-fault"; queue abc110 switch
if run_bridge; then exit 1; fi
assert_no_success
assert_report '"step":"verify","state":"failed"'
grep -Fxq restore "$lab/actions"
echo 'PASS — несовпадение счётчиков блокирует повышение запасного и смену домена'

for code_scope in both data; do
  reset_receipt_case; refresh_args=; refresh_id=abc111
  if [[ "$code_scope" == data ]]; then refresh_args=code=0; refresh_id=abc112; fi
  queue "$refresh_id" refresh "$refresh_args"; run_bridge
  assert_report '"state":"done"'
  cmp "$lab/source-counts" "$lab/peer-counts"
  [[ "$(cat "$lab/published-last-refresh")" != prior-refresh && "$(cat "$lab/domain")" == home ]]
  [[ ! -e "$DC_DIR/.ha-operation" && ! -e "$HA_SWITCH_DIR_HOST/current" ]]
  echo "PASS — refresh $code_scope: отчёт done и last-refresh только после сверки"
done
# Root только в одноразовом Linux-контейнере. Получатель rsync работает
# от nobody: общий каталог доступен для создания файлов, но принадлежит root.
if [[ -n "${REAL_RSYNC:-}" && "$EUID" == 0 && -f /.dockerenv ]]; then
  chmod o+x "$lab"
  export C330_TEST_RSYNC_WRITE=1 RSYNC_RUNUSER="$(command -v runuser)"
  [[ -x "$RSYNC_RUNUSER" ]]
  for kind in refresh switch; do
    reset_receipt_case
    from="$DATA_DIR/uploads/shared"; to="$HA_PEER_DATA/uploads/shared"
    mkdir -p "$from" "$to"
    chmod 0777 "$to" "$HA_PEER_DATA/uploads"
    rm -f "$from/late" "$to/late" "$to/first"
    printf origin > "$from/existing"; printf peer > "$to/existing"
    printf first > "$from/first"
    touch -t 200102030405 "$to/existing"
    touch -t 200203040506 "$from/first" "$from"
    touch -t 200305060708 "$to" "$HA_PEER_DATA/uploads"
    from_time="$(stat -c %Y "$from")"; to_time="$(stat -c %Y "$to")"
    saved_time="$(stat -c %Y "$to/existing")"
    [[ "$from_time" != "$to_time" ]]
    if runuser -u nobody -- touch -t 200203040506 "$to" 2>/dev/null; then exit 1; fi
    : > "$lab/photo-status"
    case "$kind" in refresh) job=abc114 ;; switch) job=abc115 ;; esac
    queue "$job" "$kind"
    if ! run_bridge; then
      cat "$lab/photo-status"; tail -12 "$HA_SWITCH_DIR_HOST/switch.log"; exit 1
    fi
    [[ "$(cat "$lab/photo-status")" == $'0\n0' ]]
    assert_report '"state":"done"'
    [[ "$(cat "$to/existing")" == peer && "$(stat -c %Y "$to/existing")" == "$saved_time" ]]
    for added in first late; do
      cmp "$from/$added" "$to/$added"
      [[ "$(stat -c %Y "$to/$added")" == "$(stat -c %Y "$from/$added")" ]]
    done
    # Создание файла меняет mtime каталога естественно. Запрашиваемый mtime
    # источника не должен быть восстановлен поверх него.
    [[ "$(stat -c %Y "$to")" != "$(stat -c %Y "$from")" ]]
    echo "PASS — $kind: два реальных rsync, времена файлов и существующий файл сохранены"
  done

  reset_receipt_case
  mkdir -p "$DATA_DIR/uploads/blocked" "$HA_PEER_DATA/uploads/blocked"
  chmod 0755 "$HA_PEER_DATA/uploads/blocked"
  printf rejected > "$DATA_DIR/uploads/blocked/new"
  : > "$lab/photo-status"
  queue abc116 refresh 'code=0'
  if run_bridge; then exit 1; fi
  [[ "$(cat "$lab/photo-status")" == 23 && ! -e "$HA_PEER_DATA/uploads/blocked/new" ]]
  assert_report '"step":"photos_pre","state":"failed"'
  [[ ! -e "$lab/copied-dump" ]]
  assert_no_success
  unset C330_TEST_RSYNC_WRITE
  echo 'PASS — реальный отказ записи остаётся кодом 23 и останавливает refresh до дампа'
fi
queue abc007 refresh 'code=0'; echo home > "$lab/domain"; : > "$lab/actions"; touch "$lab/disappear"
if run_bridge; then exit 1; fi
grep -Fxq 'phase=ownership' "$HA_SWITCH_DIR_HOST/current"
if grep -Fxq restore "$lab/actions"; then exit 1; fi
echo office > "$lab/domain"; rm "$lab/disappear"; run_bridge
assert_report 'Домен у соседа, этот сервер переведён в запасные.'
[[ "$(cat "$lab/role")" == standby && ! -e "$HA_SWITCH_DIR_HOST/current" ]]
echo 'PASS — потеря VPS во время readonly и подтверждение чужого владения после перезапуска'
# Неверный pin или обёртка оставляет всё незахваченным и не обновляет heartbeat.
if [[ -n "${REAL_RSYNC:-}" ]]; then
  ssh-keygen -q -t ed25519 -N '' -f "$lab/fixture-host"
  { printf 'peer.example '; cat "$lab/fixture-host.pub"; } > "$lab/known-hosts"
  cp "$HOME/bin/ssh" "$HOME/bin/c330-ssh"
  printf sample > "$DATA_DIR/uploads/файл с пробелом"
  export HA_PEER_SSH_WRAPPER="$HOME/bin/c330-ssh" HA_PEER_KNOWN_HOSTS="$lab/known-hosts" HA_PEER_KEY="$lab/fixture-host"
  export HA_PEER_HOST_KEY_ALIAS=missing.example
  rm -f "$HA_SWITCH_DIR_HOST/alive"
  queue abc330 refresh
  if run_bridge; then exit 1; fi
  [[ -f "$HA_SWITCH_DIR_HOST/request" && ! -e "$HA_SWITCH_DIR_HOST/current" && ! -e "$HA_SWITCH_DIR_HOST/alive" ]]
  export HA_PEER_HOST_KEY_ALIAS=peer.example HA_PEER_SSH_WRAPPER="$HOME/bin/invalid wrapper"
  if run_bridge; then exit 1; fi
  [[ -f "$HA_SWITCH_DIR_HOST/request" && ! -e "$HA_SWITCH_DIR_HOST/current" && ! -e "$HA_SWITCH_DIR_HOST/alive" ]]
  rm "$HA_SWITCH_DIR_HOST/request"
  unset HA_PEER_HOST_KEY_ALIAS HA_PEER_SSH_WRAPPER HA_PEER_KNOWN_HOSTS HA_PEER_KEY
  echo 'PASS — неверная обёртка или pin не захватывают заявку'
fi
for direction in home office; do
  export HA_SELF="$direction"
  if [[ "$direction" == home ]]; then other=office; id=abc004; else other=home; id=abc005; fi
  echo "$direction" > "$lab/domain"; echo main > "$lab/role"; echo standby > "$lab/peer-role"
  if [[ -n "${REAL_RSYNC:-}" ]]; then
    if [[ "$direction" == home ]]; then
      export C330_TEST_TRANSPORT=pinned HA_PEER_SSH_WRAPPER="$HOME/bin/c330-ssh" HA_PEER_KEY="$lab/fixture-host"
      export HA_PEER_HOST_KEY_ALIAS=peer.example HA_PEER_KNOWN_HOSTS="$lab/known-hosts"
    else
      export C330_TEST_TRANSPORT=legacy HA_PEER_PROXY="ssh -o 'UserKnownHostsFile=/fixture known hosts' -W %h:%p mock-vps"
    fi
  fi
  : > "$lab/actions"; queue "$id" switch
  if ! run_bridge; then tail -10 "$HA_SWITCH_DIR_HOST/switch.log"; cat "$lab/actions"; exit 1; fi
  [[ "$(cat "$lab/domain")" == "$other" && "$(cat "$lab/role")" == standby && "$(cat "$lab/peer-role")" == main ]]
  grep -Fxq restore "$lab/actions"
  grep -Fxq "vps-$other" "$lab/actions"
  [[ ! -f "$HA_SWITCH_DIR_HOST/current" && ! -f "$HA_SWITCH_DIR_HOST/request" && ! -d "$DC_DIR/.ha-operation" ]]
  unset C330_TEST_TRANSPORT HA_PEER_SSH_WRAPPER HA_PEER_HOST_KEY_ALIAS HA_PEER_KNOWN_HOSTS HA_PEER_PROXY HA_PEER_KEY
  echo "PASS — ручной маршрут $direction → $other"
done
export HA_SELF=home; echo home > "$lab/domain"; echo main > "$lab/role"; echo standby > "$lab/peer-role"
: > "$lab/actions"; queue abc008 switch; touch "$lab/final-503"
if run_bridge; then exit 1; fi
grep -Fxq phase=switched "$HA_SWITCH_DIR_HOST/current"; [[ -e "$lab/hold" && "$(cat "$lab/domain")" == office ]]
rm "$lab/final-503"; touch "$lab/foreign-409"
if run_bridge; then exit 1; fi
grep -Fxq phase=switched "$HA_SWITCH_DIR_HOST/current"; [[ -e "$lab/hold" ]]
rm "$lab/foreign-409"; touch "$lab/same-409"; run_bridge
[[ ! -e "$HA_SWITCH_DIR_HOST/current" && ! -e "$lab/hold" && "$(cat "$lab/role")" == standby ]]
[[ "$(grep -Fxc vps-office "$lab/actions")" == 1 && "$(grep -Fxc restore "$lab/actions")" == 1 ]]
echo 'PASS — финал на новом главном: 503, чужой 409 и подтверждение прежнего результата без второго переключения'
rm "$lab/same-409"; echo home > "$lab/domain"; echo main > "$lab/role"; echo standby > "$lab/peer-role"
: > "$lab/actions"; queue abc009 switch; touch "$lab/source-409"
if run_bridge; then exit 1; fi
grep -Fxq phase=terminal "$HA_SWITCH_DIR_HOST/current"; [[ ! -e "$lab/hold" ]]
touch "$lab/source-same"; run_bridge
[[ ! -e "$HA_SWITCH_DIR_HOST/current" && "$(grep -Fxc vps-office "$lab/actions")" == 1 && "$(cat "$lab/role")" == standby ]]
echo 'PASS — терминальный 409 на прежнем главном принимается только для его job и роли'
