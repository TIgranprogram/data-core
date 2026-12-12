#!/usr/bin/env bash
# Ворота перед выкладкой (RELEASE-GATE, этап 1). Запускает release.sh первым шагом; можно и отдельно:
#   bash deploy/synology/preflight.sh [--force-urgent]
# Код 0 — можно выкладывать; 1 — нельзя. Последняя строка: «ВОРОТА: ОК» или «ВОРОТА: СТОП — причина».
# Что проверяется — только то, что менялось с последней выкладки (тег release-*):
#   1 нет незакоммиченного · 2 HEAD запушен в origin · 4 сервер и конфигурация → tsc + весь юнит
#   5 pwa/admin → импорты и синтаксис, design-lint, node --test, pwa-guards · 6 pwa/admin → в коммитах «Дизайнер: принято|не нужно»
#   7 изменение манифеста/lockfile backend или коммит «Класс: L|XL» с backend/src → полный unit и машинный отчёт E2E
# --force-urgent (сайт уже сломан, чиним срочно) пропускает только 6–7; 1–5 не пропускаются никогда.
set -uo pipefail
URGENT=0; for a in "$@"; do [[ "$a" == "--force-urgent" ]] && URGENT=1; done
cd "$(git rev-parse --show-toplevel)"
git config core.hooksPath .githooks # хук меток коммита — на любом ПК
LOG="$(mktemp)"
stop() { echo "ВОРОТА: СТОП — $1"; rm -f "$LOG"; exit 1; }
ok() { echo "  ✓ $1"; }

# Не терять причину после stop(): временный $LOG удаляется, полный вывод остаётся локально вне Git.
pwa_tests_failed() {
  local failure_log="tools/logs/preflight-pwa-$(date -u +%Y%m%dT%H%M%SZ)-$$.log"
  if mkdir -p tools/logs && cp "$LOG" "$failure_log"; then
    echo "Полный журнал тестов: $failure_log"
  else
    echo "Не удалось сохранить журнал; последние строки:"
    tail -60 "$LOG"
  fi
  grep -n -A16 -B1 -E '^not ok|^✖|^test at|failureType:|^Error|^  error:' "$LOG" | head -100
  stop "node --test приложения: упали тесты, имя и причина выше; $(node --version)"
}

# 1. всё закоммичено
[[ -z "$(git status --porcelain -- backend deploy docker-compose.prod.yml)" ]] || stop "есть незакоммиченные изменения в backend/deploy — сначала коммит"
ok "незакоммиченного нет"

# 2. HEAD есть в origin (дом ↔ работа: на прод не уходит то, чего нет в репо)
BR="$(git rev-parse --abbrev-ref HEAD)"
git fetch -q origin "$BR" 2>/dev/null || echo "  ! git fetch не прошёл — сверяю с последним известным origin/$BR"
git merge-base --is-ancestor HEAD "origin/$BR" 2>/dev/null || stop "коммит $(git rev-parse --short HEAD) не запушен в origin/$BR — сначала git push"
ok "HEAD $(git rev-parse --short HEAD) есть в origin/$BR"

# 3. что менялось с прошлой выкладки
BASE="$(git describe --tags --abbrev=0 --match 'release-*' 2>/dev/null)"
FIRST=0; [[ -z "$BASE" ]] && { BASE="$(git rev-parse HEAD~20)"; FIRST=1; }
node backend/scripts/review-scope.mjs owners --verify-range "$BASE..HEAD" || stop "нет актуального подтверждения владельцев зон в коммитах выпуска"
ok "проверки зон сверены с дельтами выпуска"
CHANGED="$(git -c core.quotepath=off diff --name-only --no-renames "$BASE" HEAD --)" || stop "не удалось определить дельту выпуска"
if gate_note="$(node tools/dc.mjs gate --since "$BASE" 2>>"$LOG")"; then
  [[ -z "$gate_note" ]] || echo "  ! $gate_note"
else
  echo "  ! Сводка проверок участков недоступна"
fi
SRC=0; UI=0
BIG=""
if [[ $URGENT == 0 && $FIRST == 0 ]]; then
  for h in $(git rev-list --no-merges "$BASE..HEAD" -- backend/src); do
    git log -1 --format=%B "$h" | grep -qE '^Класс: (L|XL)' && { BIG="$h"; break; }
  done
fi
grep -qE '^backend/((src|test)/|(package\.json|pnpm-lock\.yaml|tsconfig(\.build)?\.json|nest-cli\.json|jest\.config\.ts)$)' <<<"$CHANGED" && SRC=1
grep -qE '^backend/(pwa|admin)/' <<<"$CHANGED" && UI=1
ok "с $( [[ $FIRST == 1 ]] && echo "HEAD~20 (тега выкладки ещё нет)" || echo "$BASE"): сервер $([[ $SRC == 1 ]] && echo менялся || echo нет), экран $([[ $UI == 1 ]] && echo менялся || echo нет)"

# 4. сервер: типы и весь юнит
if [[ $SRC == 1 || $UI == 1 || -n "$BIG" ]]; then
  node tools/check-backend-deps.mjs || stop "зависимости backend не соответствуют lockfile"
fi
if [[ $SRC == 1 || -n "$BIG" ]]; then
  (cd backend && npx tsc --noEmit) >"$LOG" 2>&1 || { tail -8 "$LOG"; stop "tsc: ошибки типов"; }
  (cd backend && npx jest --silent) >"$LOG" 2>&1 || { grep -E '●|FAIL|Tests:' "$LOG" | head -8; stop "юнит-тесты упали"; }
  ok "tsc 0; юнит: $(grep -E '^Tests:' "$LOG" | tail -1 | sed 's/^Tests: *//')"
  node backend/scripts/check-map.mjs >"$LOG" 2>&1 || echo "  ! карта: $(cat "$LOG")" # предупреждение, выкладку не держит
fi

# Настройки линтера могут менять ворота даже без правок файлов экранов.
if [[ $UI == 1 ]] || grep -qE '^backend/scripts/design-(lint\.mjs|allow\.json|baseline\.json)$' <<<"$CHANGED"; then
  node backend/scripts/design-lint.mjs >"$LOG" 2>&1 || { tail -25 "$LOG"; stop "design-lint: нарушений больше согласованного baseline"; }
fi

# 5. экран: синтаксис и импорты всех .js, тесты логики приложения, pwa-guards
if [[ $UI == 1 ]]; then
  node backend/scripts/pwa-import-check.mjs >"$LOG" 2>&1 || { head -8 "$LOG"; stop "приложение/админка: сломан синтаксис или импорт"; }
  ok "$(tail -1 "$LOG")"
  # find — надёжнее кавычек с ** на Windows/Git Bash; Node 20+ с --experimental-vm-modules
  mapfile -t PWA_TESTS < <(find backend/pwa -name '*.test.mjs' | sort)
  [[ ${#PWA_TESTS[@]} -gt 0 ]] || stop "нет backend/pwa/**/*.test.mjs"
  # На рабочем ПК браузерные тесты делят процессоры с Chromium. Два набора
  # одновременно оставляют ресурс для отрисовки при полном прогоне.
  # Урок C291: на Windows/Edge SmartScreen concurrency=2 иногда роняет shared
  # browser («Target page, context or browser has been closed») в C068 — один повтор.
  if ! node --experimental-vm-modules --test --test-concurrency=2 "${PWA_TESTS[@]}" >"$LOG" 2>&1; then
    if grep -q 'browser has been closed\|Target closed' "$LOG"; then
      echo "  ! повтор node --test: закрытие браузера при concurrency=2" >&2
      node --experimental-vm-modules --test --test-concurrency=1 "${PWA_TESTS[@]}" >"$LOG" 2>&1 || pwa_tests_failed
    else
      pwa_tests_failed
    fi
  fi
  (cd backend && npx jest src/pwa-guards --silent) >"$LOG" 2>&1 || { grep -E '●|Tests:' "$LOG" | head -6; stop "pwa-guards упал"; }
  ok "node --test и pwa-guards зелёные"
fi

# C166: изменения HA/выпуска требуют изолированных host-проверок, а не только backend/UI.
if grep -qE '^deploy/synology/(preflight\.sh|lib/full-e2e\.mjs|full-e2e\.test\.mjs)$|^tools/night(\.mjs|/(full-e2e|loopback-port)\.mjs)$|^docs/crew/C283-project-reliability/evidence/full-e2e\.mjs$' <<<"$CHANGED"; then
  node --test deploy/synology/full-e2e.test.mjs >"$LOG" 2>&1 || { tail -25 "$LOG"; stop "изолированная проверка отчёта полного E2E"; }
fi
if grep -qE '^deploy/ha/switch/|^deploy/synology/(release|rollback|preflight|receive-reserve)\.sh$|^deploy/synology/(release(-flow)?|receive-reserve)\.test\.mjs$|^tools/test/ha-(bridge|standby)\.sh$' <<<"$CHANGED"; then
  for f in deploy/ha/switch/*.sh deploy/synology/{release,rollback,receive-reserve}.sh; do
    bash -n "$f" >"$LOG" 2>&1 || { tail -8 "$LOG"; stop "синтаксис HA: $f"; }
  done
  node --test deploy/synology/release-flow.test.mjs deploy/synology/release.test.mjs deploy/synology/receive-reserve.test.mjs >"$LOG" 2>&1 || { tail -25 "$LOG"; stop "изолированные тесты выпуска/отката"; }
  for f in tools/test/ha-bridge.sh tools/test/ha-standby.sh; do
    bash "$f" >"$LOG" 2>&1 || { tail -25 "$LOG"; stop "изолированные проверки HA: $f"; }
  done
  ok "HA: синтаксис, выпуск/откат и оба изолированных направления зелёные"
fi

# 6–7. след процесса в коммитах (трейлеры CLAUDE.md «Правила работы»)
if [[ $URGENT == 1 ]]; then
  echo "  ! --force-urgent: приёмка дизайнера и full не проверялись — после выкладки догнать"
elif [[ $FIRST == 1 ]]; then
  echo "  ! первая выкладка с воротами: метки «Дизайнер:» и «Класс:» не проверялись (тега release-* ещё нет)"
else
  if [[ $UI == 1 ]]; then
    MISS=""
    # поздняя приёмка: более поздний коммит в выкладке несёт строку «Дизайнер принял позже: <хэш>»
    # (история не переписывается; приёмку делает datacore-designer, доказательства — в crew)
    LATE="$(git log --format=%B "$BASE..HEAD" | sed -nE 's/^Дизайнер принял позже: *([0-9a-f]{7,40}).*/\1/p')"
    # слияния веток пропускаем: метки стоят в самих слитых коммитах, они проверяются по одному
    for h in $(git rev-list --no-merges "$BASE..HEAD" -- backend/pwa backend/admin); do
      git log -1 --format=%B "$h" | grep -qE '^Дизайнер: (принято|не нужно)' && continue
      for l in $LATE; do [[ "$h" == "$l"* ]] && continue 2; done
      MISS+=" $(git rev-parse --short "$h")"
    done
    [[ -z "$MISS" ]] || stop "коммиты вида без «Дизайнер: принято|не нужно»:$MISS — нужен просмотр datacore-designer"
    ok "приёмка дизайнера отмечена"
  fi
  E2E_REASON=""
  if grep -qE '^backend/(package\.json|pnpm-lock\.yaml)$' <<<"$CHANGED"; then
    E2E_REASON="изменились зависимости backend"
  elif [[ -n "$BIG" ]]; then
    E2E_REASON="L/XL ($(git rev-parse --short "$BIG"))"
  fi
  if [[ -n "$E2E_REASON" ]]; then
    node deploy/synology/lib/full-e2e.mjs || stop "$E2E_REASON: нужен машинный отчёт полного E2E для текущих входов (TEST-LOG → full-e2e.json)"
    ok "полный unit и E2E проверены ($E2E_REASON)"
  fi
fi

rm -f "$LOG"
echo "ВОРОТА: ОК"
