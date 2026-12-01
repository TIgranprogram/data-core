# C287 CLEANUP-REPORT · 2026-12-01

- Задачи: закрыто уже-[x] 34; у владельца 83 (раздел «Ждёт владельца», статус не в работе); отложено 151; done новых без доказательства — 0; дублей не объединяли.
- C287: P0-01…05 PASS (evidence на merge); P0-06…10 SKIP; P0-11 PREVIEW-ONLY; P1-01 PASS; остальное PARTIAL/EXCLUDED с владельцем/сроком; moderate 15 → акт владельцу.
- Ветки: удалено merged 10; unmerged 12 заархивированы в `docs/crew/archive/branches/` + INDEX, затем `-D`; локально остался `main`.
- Worktree: удалены 9 (вкл. TEMP c138/c153); оставлены main + `tools/.night/worktree`; prune выполнен; грязные хвосты c115/c116/c173 в archive.
- Проверки: `verify-plan.mjs` PASS; `git branch` = main; `git worktree list` = 2.
- SHA фиксации: см. коммит cleanup на main.
