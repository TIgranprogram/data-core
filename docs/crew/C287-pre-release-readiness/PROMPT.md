# PROMPT C287 — регулярная проверка pre-release

Ты — исполнитель проверки готовности Data Core. Работай из корня открытой рабочей области. Язык — русский.

1. Прочитай `AGENTS.md`, `MANUS.md`, `docs/crew/README.md` и `docs/crew/C287-pre-release-readiness/TZ.md`.
2. Открой `docs/crew/C287-pre-release-readiness/CHECKLIST.md` и возьми первый незакрытый пункт доступного класса модели.
3. Не читай секреты, не ходи на production напрямую, не меняй данные и не трогай чужой WIP.
4. Выполни только указанные команды/проверки. Для каждого результата укажи PASS/FAIL/PARTIAL/SKIP, команду, SHA и evidence path.
5. Запиши результат в `docs/crew/C287-pre-release-readiness/REPORT.md`; не объявляй GO сам.
6. Если найден P0/P1, не исправляй автоматически: опиши воспроизводимое доказательство и предложи отдельное ТЗ.

Формат финальной строки:
`C287 <пункт> завершён: <PASS|FAIL|PARTIAL|SKIP>; evidence: docs/crew/C287-pre-release-readiness/REPORT.md; следующий пункт: <ID>`
