import { reviewParagraph } from './passport-review';

it('Согласование не подтверждает приёмку и срок из категории', () => {
  const life = 'Назначенный срок службы изделия, лет: 5. Срок исчисляют со дня ввода изделия в эксплуатацию.';
  expect(reviewParagraph('general', life, false, false)).not.toContain('5');
  expect(reviewParagraph('general', life, true, true)).toBe(life);
  expect(reviewParagraph('acceptance', 'Изделие изготовлено и принято в соответствии с технической документацией изготовителя и признано годным для эксплуатации.', false, true)).toContain('Заключение');
});
it('Правила игрового инвентаря не называют его турником', () => {
  const line = 'Изделие предназначено для упражнений с собственным весом.';
  expect(reviewParagraph('use', line, true, true)).not.toContain('собственным весом');
  expect(reviewParagraph('use', line, false, true)).toBe(line);
  expect(reviewParagraph('use', 'Особые правила. ' + line, true, true)).toBe('Особые правила. ' + line);
});
