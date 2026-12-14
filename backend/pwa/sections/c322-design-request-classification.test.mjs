import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./design-requests.js', import.meta.url), 'utf8')
  .replace(/^import .*\r?\n/gm, '').replace(/^export /gm, '');

async function fixture(sections) {
  let model;
  const form = vm.runInNewContext(source + '\ndesignRequest.form;', {
    productClassification: async () => ({ sections, groups: [
      { section: 'Тренажёры', value: 'Силовые' },
      { section: 'Тренажёры', value: 'Уличные' },
      { section: 'Благоустройство', value: 'Скамьи' },
    ] }),
    screenCard: config => config,
    sideNote: text => text,
    stack: (...children) => children,
    funnel: config => {
      model = config;
      return { el: 'funnel', update: next => { model.steps = next.steps; } };
    },
  });
  const widgetFactory = (await form.fields()).find(field => field.key === 'tg').widget;
  const open = () => widgetFactory();
  let widget = open();
  return {
    label: () => widget.el,
    values: key => [...model.steps.find(step => step.key === key).values.map(item => item.label)],
    skipped: key => Boolean(model.steps.find(step => step.key === key).skip),
    select: (key, value) => model.onChange(key, value),
    payload: () => JSON.parse(JSON.stringify(form.toBody({ name: 'Учебное изделие', tg: JSON.parse(widget.value) }))),
    reopen: () => { widget = open(); },
  };
}

test('ноль реальных разделов: причина видна, раздел и группа не подставляются', async () => {
  const view = await fixture([{ value: ' ' }]);
  assert.match(view.label()[0], /нет разделов продукции/);
  assert.equal(view.skipped('type'), true);
  assert.equal(view.skipped('group'), true);
  assert.throws(() => view.payload(), /Выберите раздел продукции/);
});

test('единственный раздел выбран, группа необязательна и ограничена разделом', async () => {
  const view = await fixture([{ value: 'Тренажёры' }]);
  assert.match(view.label()[0], /Раздел: Тренажёры/);
  assert.equal(view.skipped('type'), true);
  assert.deepEqual(view.values('group'), ['Силовые', 'Уличные', 'Без группы']);
  assert.deepEqual(view.payload(), { name: 'Учебное изделие', type: 'Тренажёры' });
  view.select('group', '1');
  assert.equal(view.payload().group, 'Уличные');
  view.select('group', '');
  assert.equal(view.payload().group, undefined);
  view.reopen();
  assert.equal(view.payload().type, 'Тренажёры');
  assert.equal(view.payload().group, undefined);
});

test('два раздела: явный выбор, прежняя группа очищается при смене раздела', async () => {
  const view = await fixture([{ value: 'Тренажёры' }, { value: 'Благоустройство' }]);
  assert.equal(view.skipped('type'), false);
  assert.throws(() => view.payload(), /Выберите раздел продукции/);
  view.select('type', '0');
  view.select('group', '0');
  assert.equal(view.payload().group, 'Силовые');
  view.select('type', '');
  view.select('type', '1');
  assert.deepEqual(view.values('group'), ['Скамьи', 'Без группы']);
  assert.deepEqual(view.payload(), { name: 'Учебное изделие', type: 'Благоустройство' });
  view.select('group', '0');
  assert.equal(view.payload().group, 'Скамьи');
});
