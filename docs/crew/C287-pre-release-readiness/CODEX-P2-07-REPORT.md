# C287 P2-07 — идемпотентность после потери ответа

## Уже покрыто ранее
- (а) платёж: `supply-invoice-payments.e2e-spec.ts:32`, `:51`; `chain-payment-form.e2e-spec.ts:67`; `supply-undated-payments.e2e-spec.ts:33`
- (б) файл intake: `c169-photo-intake.e2e-spec.ts:59`, `:77`; unit `photo-intake.service.spec.ts:68`
- (в) документный intake: `c169-supplier-invoice.e2e-spec.ts:70`, `:92`; `c171-reviewed-invoice.e2e-spec.ts:59`, `:115`
- (г) веб-очередь ошибок: `client-errors.e2e-spec.ts:82`, `:266`; PWA `write-retry.test.mjs` + `errors.js` deliver

## Пробелы закрыты (`test/e2e/c287-idempotency.e2e-spec.ts`)
1. JWT `Idempotency-Key` (путь `api.js` write-retry) — тот же id; чужой payload/аккаунт → 409
2. Платёж: `clientUid` + `Idempotency-Key` + `fileIds` — один факт/id; иной amount → 409; другой JWT без дубля

## Проверки
- `npx tsc --noEmit` = 0
- e2e `c287-idempotency.e2e-spec.ts`: **2/2 PASS** (~12 s); лог `evidence/c287-p2-07-e2e.txt`

## Дефекты
- Нет (поведение текущее; чужой JWT не читает HTTP-кеш — ожидаемо, дубль режет domain `clientUid`).

## Не сделано
- Дубли c169/c171/C158 не копировались; коммит не делался; полный e2e suite не гонялся.
