/* «Разбор» в администрировании: сохраняет существующие вопросы и добавляет случаи диагностики. */
(function () {
  'use strict';
  const sources = { web: 'Сайт', pult: 'Пульт', handler: 'Обработчик', model: 'Модель' };
  const stages = { ui: 'Интерфейс', intake: 'Приём документа', extract: 'Чтение файла', classify: 'Классификация',
    match: 'Поиск совпадения', validate: 'Проверка', publish: 'Запись', model: 'Ответ модели' };
  const reasons = { source_corrected: 'Исправлен исходный документ', model_restored: 'Модель снова доступна',
    settings_corrected: 'Исправлены настройки', reviewed: 'Проверено оператором' };
  const outcomes = { retry_original: 'Повторить обработку оригинала', verify_result: 'Проверить результат', no_retry: 'Повтор не требуется' };
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const when = value => new Date(value).toLocaleString('ru-RU');
  function open(panel, kit, user, apiBase) {
    const { api, el } = kit;
    const canResolve = user?.role === 'admin' || user?.isOwner === true;
    const root = panel.querySelector('#exceptions-root');
    const questions = panel.querySelector('#questions-root');
    const choices = [...panel.querySelectorAll('[data-review-list]')];
    let serial = 0;
    function switchList(mode) {
      const cases = mode === 'exceptions';
      for (const button of choices) button.setAttribute('aria-pressed', String(button.dataset.reviewList === mode));
      root.hidden = !cases;
      questions.hidden = cases;
      panel.querySelector('.panel-note').hidden = cases;
      serial++;
      if (cases) render(); else window.dcQuestions.open(questions, kit);
    }
    choices.forEach(button => { button.onclick = () => switchList(button.dataset.reviewList); });
    switchList(choices.find(b => b.getAttribute('aria-pressed') === 'true')?.dataset.reviewList || 'questions');

    function render() {
      const form = el('div', 'filters');
      function select(title, values, parent) {
        const label = el('label', 'cx-inline', title + ' ');
        const input = el('select');
        for (const [key, text] of Object.entries(values)) {
          const option = el('option', '', text); option.value = key; input.append(option);
        }
        label.append(input); parent.append(label);
        return input;
      }
      const portKey = 'dc-review-pult-port';
      const defaultPort = '47811';
      const validPort = value => /^\d{1,5}$/.test(value) && Number(value) > 0 && Number(value) <= 65535;
      let port = defaultPort;
      try { const saved = localStorage.getItem(portKey); if (validPort(saved)) port = saved; } catch { /* приватный режим */ }
      const settings = el('details');
      settings.append(el('summary', '', 'Адрес локального Пульта'));
      const portLabel = el('label', 'cx-inline', 'Порт Пульта ');
      const input = el('input');
      input.type = 'number'; input.min = '1'; input.max = '65535'; input.required = true; input.value = port;
      portLabel.append(input); settings.append(portLabel);
      input.onchange = () => {
        if (!validPort(input.value)) { input.reportValidity(); return; }
        port = String(Number(input.value));
        try { localStorage.setItem(portKey, port); } catch { /* до конца просмотра */ }
        for (const link of list.querySelectorAll('a[data-pult]')) link.port = port;
      };
      const status = select('Состояние', { open: 'Открытые', resolved: 'Решённые' }, form);
      const source = select('Источник', { '': 'Все', ...sources }, form);
      const reload = el('button', 'btn', 'Обновить');
      const feedback = el('p', 'muted small');
      feedback.setAttribute('role', 'status');
      const list = el('div', 'exception-list');
      const more = el('button', 'btn', 'Показать ещё');
      let cursor = '';
      more.hidden = true;
      form.append(reload);
      root.replaceChildren(form, settings, feedback, list, more);

      async function load(append = false) {
        const current = ++serial;
        const query = new URLSearchParams({ status: status.value });
        if (source.value) query.set('source', source.value);
        if (append && cursor) query.set('before', cursor);
        else { cursor = ''; list.replaceChildren(); }
        more.disabled = true; more.hidden = true;
        feedback.textContent = 'Загрузка…';
        try {
          const result = await api('/client-errors/exceptions?' + query);
          if (current !== serial || !root.contains(list)) return;
          for (const row of result.items) list.append(card(row));
          cursor = result.nextCursor || '';
          feedback.textContent = list.childElementCount ? '' : 'Записей по выбранным условиям нет.';
        } catch (error) {
          if (current !== serial || !root.contains(list)) return;
          feedback.textContent = error.status === 403 ? 'Для просмотра нужен доступ к журналу.' : 'Не удалось прочитать журнал. Повторите загрузку.';
        } finally {
          if (current === serial) { more.hidden = !cursor; more.disabled = false; }
        }
      }

      function card(row) {
        const item = el('section', 'srv');
        item.append(el('h3', '', row.reason || row.code),
          el('p', 'muted small', [sources[row.source], stages[row.stage], when(row.createdAt), 'Попыток: ' + row.attempts].filter(Boolean).join(' · ')));
        const m = row.material;
        if (m?.kind === 'pult-arrival' && uuid.test(m.batchId) && uuid.test(m.arrivalId)) {
          const link = el('a', 'btn', 'Открыть поступление в Пульте');
          const params = new URLSearchParams({ batch: m.batchId, arrival: m.arrivalId, target: apiBase });
          link.dataset.pult = '';
          link.href = 'http://127.0.0.1:' + port + '/#document-intake?' + params;
          link.target = '_blank'; link.rel = 'noopener noreferrer';
          item.append(link);
        }
        if (row.decision) {
          item.append(el('p', '', [reasons[row.decision.reasonCode], outcomes[row.decision.expectedResult], when(row.decision.at)].filter(Boolean).join(' · ')));
        } else if (canResolve && row.status === 'open') {
          const detail = el('details');
          detail.append(el('summary', '', 'Зафиксировать решение'));
          const fields = el('div', 'filters'); detail.append(fields);
          const reason = select('Что исправлено', { '': 'Выберите', ...reasons }, fields);
          const expected = select('Следующий шаг', { '': 'Выберите', ...outcomes }, fields);
          const save = el('button', 'btn btn-primary', 'Сохранить решение');
          const result = el('p', 'muted small'); result.setAttribute('role', 'status');
          fields.append(save); detail.append(result); item.append(detail);
          let requestId;
          const choose = () => { requestId = null; save.disabled = !(reason.value && expected.value); };
          reason.onchange = expected.onchange = choose; choose();
          save.onclick = async () => {
            save.disabled = reason.disabled = expected.disabled = true;
            requestId ||= crypto.randomUUID();
            try {
              const resolved = await api('/client-errors/exceptions/' + encodeURIComponent(row.id) + '/resolve', {
                method: 'POST', body: JSON.stringify({ requestId, expectedRevision: row.revision, reasonCode: reason.value, expectedResult: expected.value }),
              });
              if (resolved.id !== row.id || resolved.status !== 'resolved') throw Error();
              if (root.contains(item)) {
                await load();
                if (root.contains(feedback)) feedback.textContent = 'Решение сохранено. Запись доступна в решённых.';
              }
            } catch (error) {
              result.textContent = error.status === 409 ? 'Запись уже изменилась. Обновите журнал.' : 'Ответ не подтверждён. Можно повторить сохранение.';
              reason.disabled = expected.disabled = false;
              save.disabled = error.status === 409;
            }
          };
        }
        return item;
      }
      reload.onclick = () => load();
      more.onclick = () => load(true);
      source.onchange = status.onchange = () => load();
      load();
    }
  }
  window.dcExceptionReview = { open };
})();
