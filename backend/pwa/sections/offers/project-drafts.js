import { api, captureRequestSession, session } from '../../core/api.js';
import { actions, button, confirmDlg, errText, hint, readonlyGroup, stack, toast } from '../../ui/kit/index.js';
import { busyBtn } from '../../ui/kit/busy.js';
import { positionsTable } from '../../ui/kit/screens/blocks.js';
import { projectImage } from './project-line.js';

const labels = { create: 'Создать черновик', link: 'Привязать', review: 'Проверить вручную', bound: 'Уже привязано' };
const selectable = item => item.action === 'create' || item.action === 'link';

export function productDrafts(project, ctx) {
  if (!session.sees('products') || session.user?.organizationId || project.companies.some(f => f.approved)) return null;
  const url = '/offers/projects/' + project.id + '/product-drafts';
  const scope = captureRequestSession('POST');
  const open = button({ label: 'Проверить позиции для каталога', onClick: preview });
  const box = stack(actions(open));

  function reload(message) {
    return stack(hint(message, 'danger'), actions(button({ label: 'Перечитать проект', onClick: ctx.reload })));
  }

  async function preview() {
    const done = busyBtn(open, 'Проверяю каталог…');
    try {
      scope.check();
      const plan = await api(url);
      scope.check();
      if (!open.isConnected) return;
      if (project.version !== plan.version) {
        box.replaceChildren(reload('Проект изменился. Перечитайте его перед выбором позиций.'));
        return;
      }
      if (!/^[a-f0-9]{64}$/i.test(plan.planHash)) throw new Error('Проверка каталога не завершена. Повторите проверку.');
      render(plan.items, plan.planHash);
    } catch (e) {
      if (e.status === 409) box.replaceChildren(reload(errText(e)));
      else box.replaceChildren(actions(open), hint(errText(e), 'danger'));
    } finally { done(); }
  }

  function render(items, planHash) {
    const indices = new Map(project.lines.map((line, i) => [line.sourceKey, i]));
    const remark = item => project.lines[indices.get(item.sourceKey)].review?.trim();
    function details(key) {
      const index = indices.get(key), line = project.lines[index];
      return stack(line.image ? projectImage(project, index) : null, readonlyGroup({ title: 'Позиция проекта', rows: [
        ['Замечание', line.review?.trim() ? hint(line.review, 'warn') : null],
        ['Количество', line.quantity + ' ' + line.unit], ['Характеристики', line.description || 'Не указаны'],
      ] }));
    }
    const available = items.filter(selectable);
    const selected = new Set(available.filter(i => !remark(i)).map(i => i.sourceKey));
    const close = button({ label: 'Закрыть проверку', onClick: () => { box.replaceChildren(actions(open)); open.focus(); } });
    const apply = button({ label: 'Обработать выбранные', onClick: submit });
    const summary = hint('');
    const errors = stack();
    const chosen = () => available.filter(i => selected.has(i.sourceKey));
    function update() {
      const created = chosen().filter(i => i.action === 'create').length;
      summary.textContent = 'Новых черновиков без цены — ' + created + '. Привязок к существующим — ' +
        (selected.size - created) + '. Пропусков — ' + (items.length - selected.size) + '.';
      apply.disabled = !selected.size;
    }
    const table = positionsTable({
      label: 'Сверка с каталогом продукции',
      columns: [{ label: '№' }, { label: 'Позиция', wrap: true }, { label: 'Действие', wrap: true }],
      groups: [{ rows: items.map(item => ({
        key: selectable(item) ? item.sourceKey : null,
        expand: () => details(item.sourceKey),
        cells: [item.sourceNo, remark(item) ? stack(item.name, hint('Есть замечание', 'warn')) : item.name,
          stack(labels[item.action], hint([item.sku, item.reason].filter(Boolean).join(' · ')))],
      })) }],
      pick: {
        isOn: r => selected.has(r.key),
        set(r, on) { if (on) selected.add(r.key); else selected.delete(r.key); update(); },
      },
    });
    update();
    box.replaceChildren(summary, actions(available.length ? apply : null, close), errors,
      hint('Совпадение в каталоге не подтверждает исполнение и цену. Нажмите на позицию для сверки. Строки с замечаниями отмечайте вручную.'), table);

    async function submit() {
      if (apply.disabled) return;
      const sourceKeys = chosen().map(i => i.sourceKey);
      const done = busyBtn(apply, null);
      try {
        if (!await confirmDlg('Обработать позиции проекта «' + project.title + '»?', summary.textContent +
          '\nВыбранные позиции будут связаны с каталогом продукции.', { okText: 'Подтвердить', signal: scope.signal })) return;
        if (!apply.isConnected) return;
        errors.replaceChildren();
        table.inert = true;
        close.disabled = true;
        await ctx.run(async () => {
          scope.check();
          if (!apply.isConnected) return;
          const fresh = await api(url, { method: 'POST', body: { version: project.version, planHash, sourceKeys }, timeout: 120000 });
          scope.check();
          if (fresh?.id !== project.id || !(fresh.version > project.version)) throw new Error('Проверьте результат обработки.');
          if (!apply.isConnected) return;
          await ctx.setRow(fresh);
          toast('Связано с каталогом · ' + sourceKeys.length);
        });
      } catch (e) {
        if (e.status === 400 || e.status === 422) errors.replaceChildren(hint(errText(e), 'danger'));
        else box.replaceChildren(reload(errText(e)));
      } finally {
        done();
        table.inert = false;
        close.disabled = false;
        if (apply.isConnected) apply.focus({ preventScroll: true });
      }
    }
  }
  return box;
}
