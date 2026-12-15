#!/usr/bin/env bash
# Проверяем реальный switch-watch с изолированными API, двумя хостами и VPS.
# Логику самой команды на принимающем хосте проверяет ha-standby.sh.
set -euo pipefail
base="$(cd "$(dirname "$0")/../.." && pwd)"
lab="$(mktemp -d)"
trap 'rm -rf -- "$lab"' EXIT
# Прежний флаг оставлен для Linux-профиля, в котором проверялась доставка rsync.
export REAL_RSYNC=""
if [[ "${C330_REAL_RSYNC:-0}" == 1 ]]; then
  export REAL_RSYNC="$(command -v rsync)"
  [[ -n "$REAL_RSYNC" ]] || exit 1
fi
export UPLOAD_HELPER="$base/deploy/ha/switch/transfer-uploads.cjs"
export LAB="$lab" HOME="$lab/home" PATH="$lab/home/bin:$PATH"
mkdir -p "$HOME/bin"
export DC_DIR="$lab/source" DATA_DIR="$lab/data" HA_SWITCH_DIR_HOST="$lab/data/switch"
export HA_PEER_DC_DIR="$lab/peer" HA_PEER_DATA="$lab/peer-data" HA_API=http://mock HA_PEER_API=http://peer
export HA_PEER_SSH=mock-peer HA_PEER_HOST=peer-host HA_VPS_SSH=mock-vps HA_COUNT_COLLS="backuptargets users catalogitems catalogitems app_control_state auditlogs"
export PEER_INFO_EVERY=0 MSYS_NO_PATHCONV=1
export REAL_DF="$(command -v df)"
cat > "$HOME/bin/df" <<'STUB'
#!/usr/bin/env bash
if [[ -f "$LAB/low-disk" && "${!#}" == "$HA_SWITCH_DIR_HOST" ]]; then
  printf 'Avail\n1024\n'; exit
fi
exec "$REAL_DF" "$@"
STUB
mkdir -p "$DC_DIR" "$HA_PEER_DC_DIR" "$HA_SWITCH_DIR_HOST" "$DATA_DIR/uploads" "$HA_PEER_DATA/switch" "$HA_PEER_DATA/uploads"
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
if [[ "$1" == -c && "$2" == %a && "${!#}" == "$HA_SWITCH_DIR_HOST"/.refresh-dump-* ]]; then
  printf '700
'; exit
fi
exec "$NATIVE_STAT" "$@"
STUB
    ;;
esac
printf mock > "$HA_PEER_DATA/switch/secret"
: > "$HA_PEER_DC_DIR/.env"
printf 'HA_VPS_SSH=mock-vps\n' > "$HA_PEER_DATA/switch/bridge.env"
cat > "$HOME/bin/hostname" <<'STUB'
#!/usr/bin/env bash
printf 'peer-host\n'
STUB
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
cat > "$HOME/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$*" in
  'inspect -f '*'/app/uploads'*) printf '%s\n' "$DATA_DIR/uploads" ;;
  'exec datacore-backend printenv HA_SELF') [[ -n "${MOCK_PEER_SITE:-}" ]]; echo "$MOCK_PEER_SITE" ;;
  *'app_control_state.findOne'*) cat "$LAB/peer-role" ;;
  'exec -i datacore-backend node '*)
    if [[ "${7:-}" == -- && "${6:-}" == *'HA-UPLOAD-END-V1'* ]]; then
      upload_eval="$6"
      shift 7
      if [[ -n "${MOCK_PEER_SITE:-}" ]]; then
        local_code="$upload_eval"
        if [[ "$1" == apply ]]; then
          [[ "$(cat "$HA_PEER_DC_DIR/.ha-operation/owner")" == "uploads-$2" &&
            -f "$HA_PEER_DC_DIR/.ha-operation/watch-held" ]]
        fi
        # Используется скрипт из SSH-команды. На старом получателе файла нет.
        { printf 'const receiverRoot = %s;\n' "$(node -p 'JSON.stringify(process.env.DATA_DIR+"/uploads")')"
          printf '%s\n' "$local_code" | sed "s@const root = '/app/uploads';@const root = receiverRoot;@"
        } > "$LAB/remote-upload-code"
        actual_code="$(cat "$LAB/remote-upload-code")"
        exec node -e "$actual_code" -- "$@"
      fi
      case "$(uname -s)" in
        Linux*) exec node -e 'require(process.env.UPLOAD_HELPER).run(process.env.DATA_DIR+"/uploads",process.argv.slice(1))' -- "$@" ;;
        *) case "$1" in
          snapshot) printf '0\n[]\n' ;;
          seal) printf '[]\n' ;;
          sealed-snapshot) [[ "$(cat)" == '[]' ]]; printf '0\n[]\n' ;;
          send) cat; printf 'HA-UPLOAD-END-V1 %s %s %s %s\n' "$2" "$3" "$4" "$5" ;;
          *) exit 90 ;;
        esac ;;
      esac
    else
      shift 3; exec "$@"
    fi ;;
  'ps --format {{.Names}}') echo datacore-backend ;;
  *'mongodump '*)
    [[ "$*" == *' --excludeCollection backuptargets '* ]]
    [[ ! -f "$LAB/disappear" ]] || echo unknown > "$LAB/domain"
    [[ ! -f "$LAB/source-fault-owner" ]] || cat "$LAB/source-fault-owner" > "$LAB/domain"
    case "$(cat "$LAB/dump-fault" 2>/dev/null || true)" in
      local-timeout) exec /bin/sleep 15 ;;
      term-owner) touch "$LAB/term-owner-ready"; /bin/sleep 2; gzip -c "$LAB/source-counts" ;;
      source) echo private-dump-error >&2; exit 7 ;;
      empty) gzip -c </dev/null ;;
      invalid) printf 'not gzip' ;;
      *)
        if [[ -f "$LAB/seal-regression" ]]; then
          [[ "$(cat "$LAB/mode")" == readonly && -s "$DATA_DIR/uploads/sealed-fixture" ]]
          { cat "$LAB/source-counts"; printf 'attachment=sealed-fixture\n'; } | gzip -c
        else
          gzip -c "$LAB/source-counts"
        fi ;;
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
if [[ -f "$LAB/normal-vps-change" && "$body" == *'"state":"running","mode":"normal"'* ]]; then
  grep -Fxq phase=ownership "$HA_SWITCH_DIR_HOST/current"
  rm -- "$LAB/normal-vps-change"
  echo office > "$LAB/domain"
  echo -n 503
  exit
fi
if [[ -f "$LAB/replay-vps-change" && "$body" == *'"state":"failed"'* ]]; then
  phase="$(cat "$LAB/replay-vps-change")"
  if [[ "$body" == *'"step":"'"$phase"'"'* ]]; then
    rm -- "$LAB/replay-vps-change"
    echo office > "$LAB/domain"
    echo -n 503
    exit
  fi
fi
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
if [[ "$body" == *'"mode":"readonly"'* ]]; then
  if [[ "${C332_TEST_BLOCKED_DIR:-0}" == 1 ]]; then
    printf late > "$DATA_DIR/uploads/shared/late"
    touch -t 200403040506 "$DATA_DIR/uploads/shared/late" "$DATA_DIR/uploads/shared"
  fi
  if [[ -f "$LAB/seal-regression" ]]; then printf initial > "$DATA_DIR/uploads/sealed-fixture"; fi
  echo readonly > "$LAB/mode"
fi
if [[ "$body" == *'"mode":"normal"'* ]]; then
  if [[ "$(cat "$LAB/dump-fault" 2>/dev/null || true)" != normal_unconfirmed ]]; then
    echo normal > "$LAB/mode"
    case "$(cat "$LAB/seal-regression" 2>/dev/null || true)" in
      removed) rm -f -- "$DATA_DIR/uploads/sealed-fixture" ;;
      modified) printf changed > "$DATA_DIR/uploads/sealed-fixture" ;;
    esac
  fi
fi
if [[ "$body" == *'"state":"failed"'* && "$(cat "$LAB/role")" == main ]]; then
  cat "$LAB/mode" > "$LAB/mode-before-failed"
  echo normal > "$LAB/mode"
fi
if [[ "$body" == *'"state":"failed"'* ]]; then
  cat "$LAB/id" > "$LAB/confirmed-failed-id"
  [[ ! -f "$LAB/terminal-lost" ]] || { echo -n 503; exit 0; }
fi
state=running
if [[ "$(cat "$LAB/confirmed-failed-id" 2>/dev/null || true)" == "$(cat "$LAB/id")" ]]; then state=failed; fi
printf '{"ok":true,"role":"%s","mode":"%s","job":{"id":"%s","state":"%s"}}' "$(cat "$LAB/role")" "$(cat "$LAB/mode")" "$(cat "$LAB/id")" "$state" > "$file"
echo -n 200
STUB
cat > "$HOME/bin/ssh" <<'STUB'
#!/usr/bin/env bash
set -eu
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
  *' c332-upload '*)
    if [[ "${C330_TEST_TRANSPORT:-}" == pinned ]]; then
      [[ "$*" == *'StrictHostKeyChecking=yes'* && "$*" != *accept-new* && "$*" == *'HostKeyAlias=peer.example'* &&
         "$*" == *'KnownHostsCommand=none'* && "$*" == *'VerifyHostKeyDNS=no'* ]]
    elif [[ "${C330_TEST_TRANSPORT:-}" == legacy ]]; then
      printf '%s\n' "$@" | grep -Fxq "ProxyCommand=$HA_PEER_PROXY"
    fi
    if [[ "${C332_REAL_UPLOAD_WRAPPER:-0}" == 1 ]]; then
      case "$HA_SELF" in office) export MOCK_PEER_SITE=home ;; home) export MOCK_PEER_SITE=office ;; *) exit 92 ;; esac
      export DATA_DIR="$HA_PEER_DATA"
      printf 'HA_SELF=%s\n' "$MOCK_PEER_SITE" > "$HA_PEER_DC_DIR/.env"
      if [[ "$cmd" == *' c332-upload apply '* ]]; then
        command sh -c "$cmd" || exit $?
        if [[ "$cmd" == *"'photos_pre'"* ]]; then echo upload-photos_pre >> "$LAB/actions"
        else echo upload-photos >> "$LAB/actions"; fi
      else
        exec sh -c "$cmd"
      fi
      exit
    fi
    bash() {
      [[ "$#" == 10 && "$1" == -c && "$2" == *'hold_watch_lock'* && "$3" == c332-upload ]]
      shift 3
      local action=$1 id=$2 phase=$3 hash=$4 direction=$7 fault receipt
      [[ "$id" == "$(cat "$LAB/id")" && "$phase" =~ ^photos(_pre)?$ && "$hash" =~ ^[0-9a-f]{64}$ ]]
      [[ "$(cat "$LAB/peer-role")" == standby && "$(cat "$LAB/domain")" == "$HA_SELF" ]]
      if [[ "$action" == apply ]]; then
        fault="$(cat "$LAB/upload-fault" 2>/dev/null || true)"
        case "$fault" in
          quiet) cat >/dev/null; return 0 ;;
          wrong|wrong-direction|duplicate|stderr)
            cat >/dev/null
            receipt="HA-UPLOAD-V1 $id $phase $hash $direction 0"
            case "$fault" in
              wrong) printf '%s\n' "${receipt/$id/fffffe}" ;;
              wrong-direction) printf '%s\n' "${receipt/$direction/office-office}" ;;
              duplicate) printf '%s\n' "$receipt" "$receipt" ;;
              stderr) printf '%s\n' "$receipt" >&2 ;;
            esac
            return 0 ;;
        esac
      fi
      if [[ "$(uname -s)" == Linux ]]; then
        if [[ "$action" == apply && "${fault:-}" == truncated ]]; then
          head -c 100 | node -e 'require(process.env.UPLOAD_HELPER).run(process.env.HA_PEER_DATA+"/uploads",process.argv.slice(1))' -- "$action" "$id" "$phase" "$hash" "$direction"
        else
          node -e 'require(process.env.UPLOAD_HELPER).run(process.env.HA_PEER_DATA+"/uploads",process.argv.slice(1))' -- "$action" "$id" "$phase" "$hash" "$direction"
        fi
      else
        cat >/dev/null
        if [[ "$action" == plan ]]; then printf '[]\n'; else printf 'HA-UPLOAD-V1 %s %s %s %s 0\n' "$id" "$phase" "$hash" "$direction"; fi
      fi
      if [[ "$action" == apply ]]; then echo "upload-$phase" >> "$LAB/actions"; fi
    }
    eval "$cmd" ;;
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
  *'.refresh-dump-owner'*'rmdir'*)
    bash -c "$cmd" ;;
  *'incoming.archive.gz'*)
    if [[ "$cmd" == *'HA-DUMP-V2'* ]]; then
      [[ "$(cat "$LAB/mode")" == normal ]]
      echo after-normal >> "$LAB/dump-transfer"
    fi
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
    case "$(cat "$LAB/dump-fault" 2>/dev/null || true)" in
      corrupt) cat >/dev/null; printf broken | bash -c "$cmd"; exit $? ;;
      collision) printf previous > "$stage/incoming.archive.gz" ;;
    esac
    sh -c "$cmd" || exit $?
    gzip -dc "$stage/incoming.archive.gz" > "$LAB/copied-dump"
    if [[ -f "$LAB/disappear" ]]; then echo unknown > "$LAB/domain"; fi ;;
  *'mkdir .ha-stage-'*|*'mkdir '*/.ha-stage-*)
    if [[ "$(cat "$LAB/dump-fault" 2>/dev/null || true)" == mkdir ]]; then
      echo private-mkdir-error >&2; exit 73
    fi
    if [[ "$cmd" == *'.refresh-dump-owner'* ]]; then bash -c "$cmd"; fi ;;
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
  rm -f -- "$lab/prepared" "$lab/apply-fault" "$lab/stage-fault" "$lab/copied-dump" "$lab/dump-fault" "$lab/upload-fault" "$lab/dump-transfer" "$lab/seal-regression" "$lab/confirmed-failed-id" "$lab/source-fault-owner" "$lab/terminal-lost"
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
for fault in source local-timeout receiver timeout empty invalid quiet duplicate-receipt mkdir corrupt collision normal_unconfirmed; do
  reset_receipt_case
  echo "$fault" > "$lab/dump-fault"
  queue "abc$dump_number" refresh 'code=0'
  if [[ "$fault" == local-timeout ]]; then export T_DUMP=3; fi
  if run_bridge; then exit 1; fi
  unset T_DUMP
  assert_no_success
  assert_report '"mode":"readonly"'
  assert_report '"step":"dump","state":"failed"'
  [[ "$(cat "$lab/mode")" == normal ]]
  [[ -z "$(find "$HA_SWITCH_DIR_HOST" -maxdepth 1 -name '.refresh-dump-*' -print -quit)" ]]
  if grep -Fxq restore "$lab/actions"; then exit 1; fi
  log="$HA_SWITCH_DIR_HOST/switch.log"
  case "$fault" in
    source) grep -Fq "дамп abc$dump_number: local_capture_rc=7 " "$log" ;;
    local-timeout) grep -Fq "дамп abc$dump_number: local_capture_rc=124 " "$log" ;;
    empty|invalid) grep -Eq "дамп abc$dump_number: local_capture_rc=[1-9][0-9]* .*validation=failed" "$log" ;;
    receiver) grep -Eq "дамп abc$dump_number: receiver_rc=255 .*validation=unconfirmed" "$log" ;;
    timeout) grep -Eq "дамп abc$dump_number: receiver_rc=124 .*validation=unconfirmed" "$log" ;;
    quiet|duplicate-receipt) grep -Eq "дамп abc$dump_number: receiver_rc=0 .*validation=missing_or_invalid_receipt" "$log" ;;
    mkdir) grep -Eq "дамп abc$dump_number: receiver_mkdir_rc=73 .*validation=not_started" "$log" ;;
    corrupt) grep -Eq "дамп abc$dump_number: receiver_rc=66 .*validation=unconfirmed" "$log" ;;
    collision)
      grep -Eq "дамп abc$dump_number: receiver_rc=73 .*validation=unconfirmed" "$log"
      [[ "$(cat "$HA_PEER_DC_DIR/.ha-stage-abc$dump_number/incoming.archive.gz")" == previous ]] ;;
    normal_unconfirmed) grep -Fq 'Не подтверждён возврат главного' "$log" ;;
  esac
  case "$fault" in
    source|local-timeout|empty|invalid|normal_unconfirmed)
      [[ ! -e "$lab/dump-transfer" && "$(cat "$lab/mode-before-failed")" == readonly ]] ;;
    *) [[ "$(cat "$lab/mode-before-failed")" == normal ]] ;;
  esac
  [[ -z "$(find "$HA_PEER_DC_DIR" -type f -name 'incoming.archive.gz.part.*' -print -quit)" ]]
  if grep -Eq 'private-(dump|receiver|mkdir)-error|not gzip' "$log"; then exit 1; fi
  dump_number=$((dump_number + 1))
  echo "PASS — отказ дампа до восстановления: $fault"
done

reset_receipt_case
touch "$lab/low-disk"
queue abc136 refresh 'code=0'
if run_bridge; then exit 1; fi
assert_no_success
assert_report '"step":"preflight","state":"failed"'
if grep -Fq '"mode":"readonly"' "$lab/reports"; then exit 1; fi
[[ "$(cat "$lab/mode")" == normal && ! -e "$lab/dump-transfer" ]]
rm -- "$lab/low-disk"
echo 'PASS — нехватка места обнаружена до readonly'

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
# Отсутствие единственной точной квитанции останавливает работу до дампа.
upload_number=160
for upload_fault in quiet wrong wrong-direction duplicate stderr; do
  reset_receipt_case; echo "$upload_fault" > "$lab/upload-fault"
  queue "abc$upload_number" refresh 'code=0'
  if run_bridge; then exit 1; fi
  assert_report '"step":"photos_pre","state":"failed"'
  [[ ! -e "$lab/copied-dump" ]]
  assert_no_success
  upload_number=$((upload_number + 1))
done
echo 'PASS — ложная и отсутствующая квитанция вложений блокирует дамп'
rm -f -- "$lab/upload-fault"

# Файл появился после photos_pre до readonly, вошёл в учебный дамп, затем пропал или изменился.
if [[ "$(uname -s)" == Linux ]]; then
  seal_id=185
  for alteration in removed modified; do
    reset_receipt_case
    printf '%s\n' "$alteration" > "$lab/seal-regression"
    queue "abc$seal_id" refresh 'code=0'
    if run_bridge; then exit 1; fi
    assert_report '"step":"photos","state":"failed"'
    assert_no_success
    grep -Fxq 'attachment=sealed-fixture' "$lab/copied-dump"
    [[ "$(cat "$lab/mode-before-failed")" == normal && ! -e "$HA_PEER_DATA/uploads/sealed-fixture" ]]
    if grep -Eq '^(upload-photos|restore)$' "$lab/actions"; then exit 1; fi
    [[ ! -e "$HA_PEER_DC_DIR/.ha-stage-abc$seal_id" ]]
    rm -f -- "$DATA_DIR/uploads/sealed-fixture"
    seal_id=$((seal_id + 1))
    echo "PASS — перечень под readonly блокирует restore при изменении файла: $alteration"
  done
  reset_receipt_case
fi

if [[ "$(uname -s)" == Linux ]]; then
  reset_receipt_case
  printf term-owner > "$lab/dump-fault"
  queue abc188 refresh 'code=0'
  bash "$base/deploy/ha/switch/switch-watch.sh" &
  active_watch=$!
  for ((step=0; step<100; step++)); do
    [[ -e "$lab/term-owner-ready" ]] && break
    /bin/sleep 0.02
  done
  [[ -e "$lab/term-owner-ready" && "$(cat "$lab/mode")" == readonly ]]
  grep -Fxq 'phase=ownership' "$HA_SWITCH_DIR_HOST/current"
  echo unknown > "$lab/domain"
  kill -TERM "$active_watch"
  if wait "$active_watch"; then exit 1; fi
  [[ -z "$(find "$HA_SWITCH_DIR_HOST" -maxdepth 1 -name '.refresh-dump-*' -print -quit)" ]]
  run_bridge
  [[ "$(cat "$lab/mode")" == readonly && ! -e "$lab/dump-transfer" ]]
  grep -Fxq 'phase=ownership' "$HA_SWITCH_DIR_HOST/current"
  if grep -Fq '"state":"failed"' "$lab/reports"; then exit 1; fi
  echo office > "$lab/domain"
  run_bridge
  [[ "$(cat "$lab/role")" == standby && "$(cat "$lab/mode")" == readonly && ! -e "$HA_SWITCH_DIR_HOST/current" ]]
  echo 'PASS — TERM и отсутствие VPS не разрешают запись до подтверждения владельца'
  terminal_id=190
  for owner in home office; do
    reset_receipt_case
    printf source > "$lab/dump-fault"
    touch "$lab/terminal-offline"
    queue "abc$terminal_id" refresh 'code=0'
    if run_bridge; then exit 1; fi
    grep -Fxq 'phase=terminal' "$HA_SWITCH_DIR_HOST/current"
    [[ "$(cat "$lab/mode")" == readonly ]]
    rm -f -- "$lab/terminal-offline"
    : > "$lab/reports"
    echo unknown > "$lab/domain"
    run_bridge
    grep -Fxq 'phase=terminal' "$HA_SWITCH_DIR_HOST/current"
    [[ "$(cat "$lab/mode")" == readonly ]]
    if grep -Fq '"state":"failed"' "$lab/reports"; then exit 1; fi
    echo "$owner" > "$lab/domain"
    run_bridge
    assert_report '"state":"failed"'
    [[ ! -e "$HA_SWITCH_DIR_HOST/current" ]]
    if [[ "$owner" == home ]]; then
      [[ "$(cat "$lab/mode")" == normal && "$(cat "$lab/role")" == main ]]
    else
      [[ "$(cat "$lab/mode")" == readonly && "$(cat "$lab/role")" == standby ]]
    fi
    echo "PASS — отложенный failed сверяет владельца заново: $owner"
    terminal_id=$((terminal_id + 1))
  done
  reset_receipt_case
  printf source > "$lab/dump-fault"
  echo office > "$lab/source-fault-owner"
  touch "$lab/terminal-offline"
  queue abc193 refresh 'code=0'
  if run_bridge; then exit 1; fi
  grep -Fq '"role":"standby","mode":"readonly"' "$HA_SWITCH_DIR_HOST/current"
  [[ "$(cat "$lab/role")" == main && "$(cat "$lab/mode")" == readonly ]]
  rm -- "$lab/terminal-offline"
  echo home > "$lab/domain"
  run_bridge
  [[ "$(cat "$lab/role")" == main && "$(cat "$lab/mode")" == normal && ! -e "$HA_SWITCH_DIR_HOST/current" ]]
  echo 'PASS — прежняя попытка демотировать не демотирует подтверждённого владельца'

  reset_receipt_case
  printf source > "$lab/dump-fault"
  touch "$lab/terminal-lost"
  queue abc194 refresh 'code=0'
  if run_bridge; then exit 1; fi
  [[ "$(cat "$lab/role")" == main && "$(cat "$lab/mode")" == normal ]]
  grep -Fxq abc194 "$lab/confirmed-failed-id"
  grep -Fxq phase=terminal "$HA_SWITCH_DIR_HOST/current"
  rm -- "$lab/terminal-lost"
  echo office > "$lab/domain"
  run_bridge
  assert_report '"id":"self","role":"standby","mode":"readonly"'
  [[ "$(cat "$lab/role")" == standby && "$(cat "$lab/mode")" == readonly && ! -e "$HA_SWITCH_DIR_HOST/current" ]]
  echo 'PASS — потерянный ответ на уже принятый failed не оставляет второго писателя'

  reset_receipt_case
  printf source > "$lab/dump-fault"
  touch "$lab/terminal-offline"
  queue abc195 refresh 'code=0'
  if run_bridge; then exit 1; fi
  rm -- "$lab/terminal-offline"
  printf recovery > "$lab/replay-vps-change"
  : > "$lab/reports"
  run_bridge
  [[ "$(grep -cF '"step":"recovery","state":"failed"' "$lab/reports")" == 1 ]]
  grep -Fxq 'phase=terminal' "$HA_SWITCH_DIR_HOST/current"
  [[ "$(cat "$lab/role")" == main && "$(cat "$lab/mode")" == readonly ]]
  run_bridge
  [[ "$(cat "$lab/role")" == standby && "$(cat "$lab/mode")" == readonly && ! -e "$HA_SWITCH_DIR_HOST/current" ]]
  echo 'PASS — при отказе replay смена VPS учитывается до следующей попытки записи'

  reset_receipt_case
  printf source > "$lab/dump-fault"
  printf dump > "$lab/replay-vps-change"
  queue abc196 refresh 'code=0'
  if run_bridge; then exit 1; fi
  [[ "$(grep -cF '"step":"dump","state":"failed"' "$lab/reports")" == 1 ]]
  grep -Fxq 'phase=terminal' "$HA_SWITCH_DIR_HOST/current"
  [[ "$(cat "$lab/role")" == main && "$(cat "$lab/mode")" == readonly ]]
  run_bridge
  [[ "$(cat "$lab/role")" == standby && "$(cat "$lab/mode")" == readonly && ! -e "$HA_SWITCH_DIR_HOST/current" ]]
  echo 'PASS — при отказе первого failed смена VPS учитывается до следующей попытки записи'

  reset_receipt_case
  touch "$lab/normal-vps-change"
  queue abc197 refresh 'code=0'
  if run_bridge; then exit 1; fi
  [[ "$(grep -cF '"state":"running","mode":"normal"' "$lab/reports")" == 1 ]]
  assert_report '"state":"failed"'
  [[ "$(cat "$lab/role")" == standby && "$(cat "$lab/mode")" == readonly &&
    ! -e "$lab/dump-transfer" && ! -e "$HA_SWITCH_DIR_HOST/current" ]]
  echo 'PASS — 503 при возврате normal не повторяется по старому VPS, ownership сохранён до ответа'
  reset_receipt_case
fi

# Получатель по прежнему SSH работает от nobody, новый приём от владельца bind.
if [[ -n "${REAL_RSYNC:-}" && "$EUID" == 0 && -f /.dockerenv ]]; then
  chmod o+x "$lab"
  export C332_TEST_BLOCKED_DIR=1
  from="$DATA_DIR/uploads/shared"; to="$HA_PEER_DATA/uploads/shared"
  mkdir -p "$from" "$to"
  chmod 0755 "$to" "$HA_PEER_DATA/uploads"
  printf one > "$from/existing"; cp "$from/existing" "$to/existing"
  printf keep > "$to/peer-only"
  touch -t 200102030405 "$to/existing" "$to/peer-only"
  saved="$(stat -c '%i %u %g %a %Y %s' "$to/existing" "$to/peer-only")"
  rights="$(stat -c '%i %u %g %a' "$to")"
  printf first > "$from/first"
  touch -t 200203040506 "$from/first"
  if runuser -u nobody -- "$REAL_RSYNC" --ignore-existing "$from/first" "$to/" > "$lab/old-rsync" 2>&1; then exit 1; fi
  [[ ! -e "$to/first" ]]
  reset_receipt_case; echo truncated > "$lab/upload-fault"; queue abc116 refresh 'code=0'
  if run_bridge; then exit 1; fi
  assert_report '"step":"photos_pre","state":"failed"'
  [[ ! -e "$lab/copied-dump" && ! -e "$to/first" ]]
  assert_no_success
  for kind in refresh switch; do
    reset_receipt_case
    rm -f -- "$from/late" "$to/late" "$to/first"
    case "$kind" in refresh) job=abc114 ;; switch) job=abc115 ;; esac
    queue "$job" "$kind"
    run_bridge || { tail -12 "$HA_SWITCH_DIR_HOST/switch.log"; exit 1; }
    assert_report '"state":"done"'
    [[ "$(stat -c '%i %u %g %a %Y %s' "$to/existing" "$to/peer-only")" == "$saved" ]]
    [[ "$(stat -c '%i %u %g %a' "$to")" == "$rights" && "$(cat "$to/peer-only")" == keep ]]
    for added in first late; do
      cmp "$from/$added" "$to/$added"
      [[ "$(stat -c %Y "$to/$added")" == "$(stat -c %Y "$from/$added")" ]]
    done
    [[ "$(grep -nFx upload-photos "$lab/actions" | cut -d: -f1)" -lt "$(grep -nFx restore "$lab/actions" | cut -d: -f1)" ]]
    echo "PASS — $kind: вложение принято владельцем до restore, каталог и соседние файлы сохранены"
  done
  reset_receipt_case
  export HA_SELF=office C332_REAL_UPLOAD_WRAPPER=1
  echo office > "$lab/domain"
  rm -f -- "$from/late" "$to/late" "$to/first"
  [[ ! -e "$HA_PEER_DC_DIR/deploy/ha/switch/transfer-uploads.cjs" ]]
  # Воспроизводим штатный занятый flock, который освобождается в пределах этапа.
  : > "$HA_PEER_DATA/switch/.lock"
  ( flock -x 8; touch "$lab/peer-busy"; /bin/sleep 3 ) 8<"$HA_PEER_DATA/switch/.lock" &
  peer_busy=$!
  while [[ ! -e "$lab/peer-busy" ]]; do /bin/sleep 0.05; done
  queue abc118 refresh 'code=0'
  run_bridge || { tail -12 "$HA_SWITCH_DIR_HOST/switch.log"; exit 1; }
  wait "$peer_busy"
  [[ ! -e "$HA_PEER_DC_DIR/.ha-operation" ]]
  assert_report '"state":"done"'
  cmp "$from/first" "$to/first"; cmp "$from/late" "$to/late"
  [[ ! -d "$HA_PEER_DC_DIR/.ha-operation" && ! -e "$HA_PEER_DC_DIR/deploy/ha/switch/transfer-uploads.cjs" ]]
  obstacle_id=121
  for obstacle in pending-terminal request current; do
    reset_receipt_case; echo office > "$lab/domain"
    touch "$HA_PEER_DATA/switch/$obstacle"
    rm -f -- "$to/first"; queue "abc$obstacle_id" refresh 'code=0'
    if run_bridge; then exit 1; fi
    assert_report '"step":"photos_pre","state":"failed"'
    [[ -e "$HA_PEER_DATA/switch/$obstacle" && ! -e "$to/first" && ! -e "$lab/copied-dump" &&
      ! -e "$HA_PEER_DC_DIR/.ha-operation" ]]
    rm -f -- "$HA_PEER_DATA/switch/$obstacle"
    obstacle_id=$((obstacle_id + 1))
  done
  unset C332_REAL_UPLOAD_WRAPPER
  export HA_SELF=home
  echo 'PASS — новый Office запустил принятый helper на прежнем Home, замки сняты, установка helper на Home не требовалась'
  reset_receipt_case; printf different > "$from/existing"; queue abc117 refresh 'code=0'
  if run_bridge; then exit 1; fi
  [[ "$(cat "$to/existing")" == one && ! -e "$lab/copied-dump" ]]
  assert_no_success
  printf one > "$from/existing"
  unset C332_TEST_BLOCKED_DIR
  echo 'PASS — разрыв передачи и конфликт SHA не дают ложного успеха'

  # SIGKILL после создания приватной стадии: пользовательский путь ещё пуст.
  DATA_DIR="$HA_PEER_DATA" node - <<'JS'
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const root = process.env.HA_PEER_DATA + '/uploads';
const code = 'require(process.env.UPLOAD_HELPER).run(process.env.DATA_DIR+"/uploads",process.argv.slice(1))';
const data = Buffer.alloc(65536, 41);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const manifest = JSON.stringify([['shared/after-kill', data.length, sha(data), 0]]);
const digest = sha(manifest);
const ident = 'abc120 photos_pre '+digest+' office-home';
async function active(args) {
  const child = spawn(process.execPath, ['-e', code, '--', ...args], { stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  return { child, closed: new Promise(resolve => child.on('close', (rc, signal) => resolve({rc, signal, out}))) };
}
async function main() {
  const args = ['apply', ...ident.split(' ')];
  const { child, closed } = await active(args);
  child.stdin.write(manifest+'\n[0]\n');
  child.stdin.write(data.subarray(0, 1000));
  let staging;
  for (let i=0; i<100 && !staging; i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
    const candidate = (await fs.readdir(root)).find(name => name.startsWith('.ha-upload-'));
    if (candidate) {
      const entries = await fs.readdir(root+'/'+candidate);
      if (entries.includes('owner') && entries.includes('0')) staging = candidate;
    }
  }
  assert.ok(staging);
  child.kill('SIGKILL');
  assert.deepEqual(await closed, { rc: null, signal: 'SIGKILL', out: '' });
  await assert.rejects(fs.access(root+'/shared/after-kill'), {code:'ENOENT'});
  const next = await active(args);
  next.child.stdin.end(Buffer.concat([Buffer.from(manifest+'\n[0]\n'), data, Buffer.from('HA-UPLOAD-END-V1 '+ident+'\n')]));
  assert.deepEqual(await next.closed, { rc: 0, signal: null, out: 'HA-UPLOAD-V1 '+ident+' 1\n' });
  assert.deepEqual(await fs.readFile(root+'/shared/after-kill'), data);
  await assert.rejects(fs.access(root+'/'+staging), {code:'ENOENT'});
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
JS
  echo 'PASS — SIGKILL оставляет только закрытую стадию, следующая под своим замком принимает файл целиком'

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
