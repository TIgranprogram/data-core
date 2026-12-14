/* Живые агрегаты безопасности. Блок не зависит от ночных снимков. */
(function () {
  'use strict';
  const PERIODS = [[1, 'Сегодня (UTC)'], [7, '7 дней'], [30, '30 дней']];
  const FILTERS = [['all', 'Все отказы'], ['login', 'Отказы входа'], ['limit', 'Ограничения входа'], ['series', 'Серии отказов']];
  const METRICS = [['requests', 'Запросы API'], ['loginFail', 'Отказы входа'], ['loginLimited', 'Ограничения входа'], ['c401', 'HTTP 401'], ['c403', 'HTTP 403'], ['c404', 'HTTP 404'], ['c429', 'HTTP 429']];
  const AUTH_REJECTIONS = [
    ['loginFail', 'При входе'], ['c401Refresh', 'Обновление сессии'], ['c401Health', 'Проверка состояния'],
    ['c401Other', 'Остальные запросы'], ['c401Authorized', 'С заголовком авторизации'],
  ];
  const UTC = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC' });
  const UTC_EXACT = new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
    second: '2-digit', fractionalSecondDigits: 3, timeZone: 'UTC',
  });
  const number = new Intl.NumberFormat('ru-RU');
  const ipOf = value => typeof value === 'string' && /^(?:[\da-f:.]{2,45})$/i.test(value) && /[.:]/.test(value) ? value : '';
  const count = value => Number.isSafeInteger(value) && value >= 0 ? number.format(value) : 'нет данных';
  function time(value, exact = false) {
    if (!value || !Number.isFinite(Date.parse(value))) return 'нет данных';
    const date = new Date(value);
    return (exact && date.getUTCMilliseconds() ? UTC_EXACT : UTC).format(date) + ' UTC';
  }

  function create(root, { api, el, simpleTable, openVisits, openAudit, openUsers }) {
    let days = 1, active = false, generation = 0, timer, pending = false;
    let snapshot = null, filter = 'all', selected = '';
    function button(label, fn, cls = 'btn btn-sm') {
      const b = el('button', cls, label);
      b.type = 'button';
      b.addEventListener('click', fn);
      return b;
    }
    const periods = el('div', 'cc-seg');
    periods.setAttribute('role', 'group');
    periods.setAttribute('aria-label', 'Период безопасности');
    const periodButtons = PERIODS.map(([value, label]) => {
      const b = button(label, () => {
        if (value === days) return;
        days = value;
        snapshot = null;
        selected = '';
        body.replaceChildren();
        renderPeriods();
        void refresh();
      });
      periods.append(b);
      return [b, value];
    });
    function renderPeriods() {
      for (const [b, value] of periodButtons) {
        b.setAttribute('aria-pressed', String(value === days));
        b.classList.toggle('btn-primary', value === days);
      }
    }
    const refreshButton = button('Обновить', () => void refresh());
    const status = el('p', 'muted small');
    status.setAttribute('role', 'status');
    const body = el('div');
    const controls = el('div', 'filters');
    controls.append(periods, refreshButton);
    const actions = el('div', 'srv-btns');
    actions.append(button('Входы и действия', openVisits), button('Журнал', openAudit), button('Доступы пользователей', openUsers));
    root.replaceChildren(el('h3', '', 'Безопасность'), controls, status, body,
      el('p', 'panel-note', 'Учитываются запросы, дошедшие до API. Веб-сервер может отклонить часть запросов раньше. Обычные 401, 403, 404 и общий адрес сами по себе не подтверждают вторжение.'), actions);
    renderPeriods();

    const alertBox = el('p', 'error');
    alertBox.setAttribute('role', 'status');
    const selection = el('div', 'filters');
    const options = el('select');
    options.setAttribute('aria-label', 'Фильтр отказов');
    for (const [value, label] of FILTERS) {
      const option = el('option', '', label);
      option.value = value;
      options.append(option);
    }
    options.addEventListener('change', () => { filter = options.value; renderSources(); });
    const address = el('input');
    address.type = 'search';
    address.placeholder = 'IPv4 или IPv6';
    address.setAttribute('aria-label', 'Фильтр по адресу');
    address.addEventListener('input', renderSources);
    selection.append(options, address);
    const sources = el('div'), detail = el('div');

    function renderSources() {
      const items = snapshot?.items || [];
      const alerts = new Map((snapshot?.alerts || []).filter(alert => ipOf(alert.ip)).map(alert => [alert.ip, alert]));
      const candidates = filter === 'series' ? [...items, ...[...alerts.keys()]
        .filter(ip => !items.some(item => item.ip === ip)).map(ip => ({ ip, windowOnly: true }))] : items;
      const search = address.value.trim().toLowerCase();
      const matches = item => (filter === 'all' || (filter === 'login' && item.credentialRefusals > 0) ||
        (filter === 'limit' && item.loginLimited > 0) || (filter === 'series' && alerts.has(ipOf(item.ip)))) &&
        ipOf(item.ip).toLowerCase().includes(search);
      const visible = candidates.filter(item => ipOf(item.ip) && matches(item));
      const table = visible.length ? simpleTable(['Адрес', 'Запросы API', '401/403/404', 'Отказы входа', 'Лимит входа', 'Последний отказ'],
        visible.map(item => ['', count(item.requests), count(item.total), count(item.credentialRefusals), count(item.loginLimited), time(item.lastFailureAt, true)]))
        : el('p', 'muted', snapshot?.coverage?.reasons?.includes('read_unavailable') ? 'Нет данных об адресах.' : (items.length || alerts.size) ? 'По этому фильтру адресов нет.' : 'Нет зарегистрированных адресов с отказами.');
      table.querySelectorAll('tbody tr').forEach((row, i) => {
        const ip = ipOf(visible[i].ip);
        const choose = button(ip, () => { selected = ip; renderDetail(visible, alerts); }, 'btn btn-sm');
        choose.setAttribute('aria-label', 'Разбор адреса ' + ip);
        row.firstElementChild.append(choose);
      });
      sources.replaceChildren(table);
      renderDetail(visible, alerts);
    }
    function breakdown(counts, open) {
      const area = el('details');
      area.open = Boolean(open);
      area.append(el('summary', '', 'Разбивка HTTP 401'), simpleTable(['Группа', 'Количество'],
        AUTH_REJECTIONS.map(([key, title]) => [title, count(counts?.[key])])),
      el('p', 'muted small', 'Запросы с заголовком авторизации могут входить и в другие строки разбивки. Наличие заголовка не определяет причину отказа. Для старых событий разбивка может отсутствовать.'));
      return area;
    }
    function renderDetail(visible, alerts) {
      const item = visible.find(item => ipOf(item.ip) === selected);
      const wasOpen = detail.querySelector('details')?.open;
      detail.replaceChildren();
      if (!item) return;
      const title = el('b', '', 'Разбор адреса ' + selected);
      const alert = alerts.get(selected);
      const reason = alert ? 'Серия отказов входа в коротком окне. Сверьте входы и действия с журналом. При необходимости отзовите доступ в настройках пользователя.' : 'Отказы из выбранного периода.';
      detail.append(title, el('p', '', reason));
      if (alert) {
        const window = count(snapshot?.threshold?.windowMinutes);
        const label = window === 'нет данных' ? 'Короткое окно' : 'Короткое окно, ' + window + ' мин. UTC';
        detail.append(el('p', '', label + ' — отказов входа ' + count(alert.loginFail) + '. Последний отказ в окне — ' + time(alert.lastFailureAt, true) + '.'));
      }
      if (item.windowOnly) detail.append(el('p', 'muted small', 'За выбранный период счётчики этого адреса недоступны. Короткое окно может охватывать предыдущие сутки.'));
      detail.append(simpleTable(['Учтено запросов API', 'HTTP 401', 'HTTP 403', 'HTTP 404', 'HTTP 429', 'Последний отказ'],
        [[count(item.requests), count(item.c401), count(item.c403), count(item.c404), count(item.c429), time(item.lastFailureAt, true)]]), breakdown({ ...item, loginFail: item.credentialRefusals }, wasOpen));
    }

    function paint(d) {
      const unavailable = d.coverage?.reasons?.includes('read_unavailable');
      snapshot = unavailable ? { ...d, items: [], alerts: [] } : d;
      const updated = time(d.updatedAt);
      status.textContent = updated === 'нет данных' ? 'Ответ получен. Время обновления не передано.' : 'Обновлено ' + updated;
      const period = d.from && d.to ? 'С ' + time(d.from) + ' включительно, до ' + time(d.to) + ' исключительно.' : 'Точные границы периода в ответе отсутствуют.';
      const notes = [el('p', 'muted small', period)];
      if (Date.parse(d.collectionStartedAt) > Date.parse(d.from)) notes.push(el('p', 'muted small', 'Объём запросов доступен с начала сбора ' + time(d.collectionStartedAt) + '.'));
      if (unavailable) notes.push(el('p', 'error', 'Сводка временно недоступна. Повторите загрузку.'));
      if (d.coverage?.partial || d.coverage?.sourcesTruncated) notes.push(el('p', 'error', 'Охват неполный. Часть событий или адресов могла не попасть в сводку.'));
      const series = (snapshot.alerts || []).length;
      const { attempts, windowMinutes } = d.threshold || {};
      const overall = d.overallLoginAlert?.loginFail;
      const showOverall = !series && Number.isSafeInteger(overall) && overall > 0;
      alertBox.hidden = !series && !showOverall;
      alertBox.replaceChildren();
      if (series) alertBox.append(el('strong', '', 'Серия отказов входа.'), ' Адресов с серией — ' + count(series) + '. Сверьте журнал и действующие доступы.');
      else if (showOverall) alertBox.append(el('strong', '', 'Серия отказов входа по всем адресам.'),
        ' В коротком окне — ' + count(overall) + ' ответов 401 при входе. Адрес может быть неизвестен. Сверьте «Входы и действия» и журнал.');
      const threshold = Number.isSafeInteger(attempts) && Number.isSafeInteger(windowMinutes) ?
        el('p', 'muted small', 'Ориентир в настройках приложения — ' + count(attempts) + ' отказов за ' + count(windowMinutes) + ' календарных минут UTC, включая текущую.') : null;
      const counts = unavailable ? {} : d.totals;
      const totals = el('div', 'cc-cards');
      for (const [key, title] of METRICS) {
        const card = el('div', 'cx-card cc-stat');
        const value = count(counts?.[key]);
        card.append(el('div', 'muted small', title), el('div', 'cc-big' + (value === 'нет данных' ? ' cc-nodata' : ''), value));
        totals.append(card);
      }
      const totalsWasOpen = body.querySelector('details')?.open;
      options.value = filter;
      body.replaceChildren(alertBox, ...notes, ...(threshold ? [threshold] : []), totals, breakdown(counts, totalsWasOpen),
        el('h3', '', 'Адреса с отказами'), el('p', 'muted small', 'Для адреса учтены запросы в дни, когда зафиксированы его отказы. Сводка запросов API выше охватывает все наблюдения приложения.'), selection, sources, detail);
      renderSources();
    }

    function clearTimer() { clearTimeout(timer); timer = undefined; }
    function schedule(delay = 60_000) {
      clearTimer();
      if (active && !document.hidden) timer = setTimeout(() => void refresh(), delay);
    }
    async function refresh() {
      if (!active || document.hidden || pending) return;
      clearTimer();
      const ticket = generation, requestedDays = days;
      pending = true;
      refreshButton.disabled = true;
      for (const [b] of periodButtons) b.disabled = true;
      if (!snapshot) status.textContent = 'Загрузка…';
      try {
        const d = await api('/health/security?days=' + requestedDays);
        if (active && generation === ticket && days === requestedDays) paint(d);
      } catch (error) {
        if (active && generation === ticket) {
          if (error?.status === 403 || error?.status === 401) {
            snapshot = null;
            body.replaceChildren();
            status.textContent = 'Раздел доступен только администратору.';
          } else {
            const previous = snapshot ? ' Показана сводка от ' + time(snapshot.updatedAt) + '.' : '';
            status.textContent = 'Не удалось обновить сводку. Повторите загрузку.' + previous;
          }
        }
      } finally {
        pending = false;
        refreshButton.disabled = false;
        for (const [b] of periodButtons) b.disabled = false;
        schedule(generation !== ticket || days !== requestedDays ? 0 : undefined);
      }
    }
    function onVisibility() {
      clearTimer();
      if (!document.hidden) void refresh();
    }
    function setActive(value) {
      if (value === active) return;
      active = value;
      generation++;
      clearTimer();
      if (active) {
        document.addEventListener('visibilitychange', onVisibility);
        void refresh();
      } else {
        document.removeEventListener('visibilitychange', onVisibility);
        snapshot = null;
        selected = '';
        address.value = '';
        body.replaceChildren();
        status.textContent = '';
      }
    }
    return { setActive };
  }

  function setup({ $, api, el, simpleTable, isAdmin }) {
    const root = $('#security-root'), entry = $('#security-link');
    function openTab(id) {
      const tab = $('.tab[data-tab="' + id + '"]');
      tab.click();
      tab.focus();
    }
    const panel = create(root, {
      api, el, simpleTable,
      openVisits: () => {
        openTab('server');
        $('#visits-box').querySelector('button')?.click();
        $('#visits-heading').focus();
      },
      openAudit: () => openTab('audit'),
      openUsers: () => openTab('users'),
    });
    entry.addEventListener('click', () => {
      if (!isAdmin()) return;
      openTab('control');
      root.focus();
    });
    return () => {
      const allowed = isAdmin() && !$('#app-view').hidden;
      root.hidden = entry.hidden = !allowed;
      panel.setActive(allowed && !$('#tab-control').hidden);
    };
  }

  window.dcSecurity = { setup };
})();
