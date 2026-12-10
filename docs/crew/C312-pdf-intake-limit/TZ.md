# C312 — допуск нативной проверки по зафиксированным зависимостям

ТЗ gpt-6.2-astra до реализации, исполнитель gpt-6.2-sol (low). Проблема: host node_modules может отличаться от Git lockfile и Docker, давая ложные прикладные падения.

1. Readonly assertBackendDeps(root) и CLI на Node builtins: нормализовать только CRLF/LF и завершающие переводы строки, сравнить project lockfile с node_modules/.pnpm/lock.yaml. Значимые отступы не менять.
2. Для точных dependencies/devDependencies сверить version установленного package.json прямым fs-чтением, включая scoped. Диапазоны и платформенные optional не считать точными пинами.
3. Missing/corrupt/mismatch блокируют выполнение; сообщение содержит путь/пакет и npx pnpm@9.15.0 install --frozen-lockfile из backend. Автоустановки и чтения секретов нет.
4. Допуск первым в dc check, перед native preflight при SRC/UI/BIG, до Jest/listTests и отчётов в обоих full E2E-производителях. Реальные CLI без обхода; synthetic-тесты задают корректные фикстуры.
5. Проверить совпадение/CRLF, stale/missing/corrupt snapshot, неверный установленный Multer при равных снимках; в отказе ноль Jest и новых отчётов. На настоящем checkout frozen install должен дать PASS.
6. Вернуть исходный MAX для PDF; повторить граничный HTTP в закреплённом runtime, пять T26 на свежих БД и полный E2E нового чистого коммита. Старые результаты остаются историческими, формат допуска выпуска не ослабляется.
