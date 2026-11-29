// Три вымышленных описания. Проверяет классификацию после извлечения, без записи в Data Core.
import assert from 'node:assert/strict';

const samples = [
  { id: 'A', format: 'xlsx', text: 'Заголовок: Счет на оплату № 12. Перечень товаров и стоимость.', expected: 'invoice' },
  { id: 'B', format: 'pdf', text: 'Дополнительное соглашение к договору № 5. Подписи сторон.', expected: 'contract_addendum' },
  { id: 'C', format: 'png', text: 'Нечитаемое изображение без иных признаков.', expected: 'unknown' },
];
const schema = {
  type: 'object',
  properties: { kind: { type: 'string', enum: ['invoice', 'contract', 'contract_addendum', 'unknown'] } },
  required: ['kind'],
  additionalProperties: false,
};
for (const sample of samples) {
  const response = await fetch('http://127.0.0.1:1235/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({
      model: 'gemma-4-26b-a4b-it',
      messages: [
        { role: 'system', content: 'Определи деловое назначение по видимому тексту. При недостатке данных верни unknown. Формат и идентификатор определяет программа.' },
        { role: 'user', content: sample.text },
      ],
      response_format: { type: 'json_schema', json_schema: { name: 'document_kind', strict: true, schema } },
      temperature: 0, max_tokens: 80, reasoning_effort: 'none', chat_template_kwargs: { enable_thinking: false },
    }),
  });
  assert.ok(response.ok, 'Локальный сервер вернул HTTP ' + response.status);
  const reply = await response.json();
  const result = JSON.parse(reply.choices[0].message.content);
  assert.deepEqual(result, { kind: sample.expected }, sample.id);
  console.log(sample.id, sample.format, result.kind, reply.usage?.total_tokens, 'токенов');
}
