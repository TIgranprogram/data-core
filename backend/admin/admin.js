/* Data Core — статическая админка (без сборки, vanilla JS).
 * Один файл, ходит в тот же origin на /api. JWT живёт в sessionStorage.
 */
(() => {
  // Админка может жить за префиксом прокси (https://<домен>/db/admin/ → /admin/).
  // PREFIX = всё до «/admin» в текущем пути: '' локально, '/db' за nginx.
  const PREFIX = location.pathname.replace(/\/admin(\/.*)?$/, '');
  const API = PREFIX + '/api';
  const store = {
    get token() { return sessionStorage.getItem('dc_token') || ''; },
    set token(v) { v ? sessionStorage.setItem('dc_token', v) : sessionStorage.removeItem('dc_token'); },
    get refresh() { return sessionStorage.getItem('dc_refresh') || ''; },
    set refresh(v) { v ? sessionStorage.setItem('dc_refresh', v) : sessionStorage.removeItem('dc_refresh'); },
    get user() { try { return JSON.parse(sessionStorage.getItem('dc_user') || 'null'); } catch { return null; } },
    set user(v) { v ? sessionStorage.setItem('dc_user', JSON.stringify(v)) : sessionStorage.removeItem('dc_user'); },
  };

  const $ = (sel) => document.querySelector(sel);
  const el = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
  const fmtDate = (s) => s ? new Date(s).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—';

  // Вход живёт 15 минут: на 401 — один раз продлеваем по refresh-токену (как «Рабочее место»), не вышло — на вход.
  let refreshing = null;
  function refreshAccess() {
    if (!store.refresh) return Promise.resolve(false);
    refreshing ??= fetch(API + '/auth/refresh', { method: 'POST', headers: { Authorization: `Bearer ${store.refresh}` } })
      .then(async (r) => { if (!r.ok) return false; store.token = (await r.json()).access; return true; })
      .catch(() => false).finally(() => { refreshing = null; });
    return refreshing;
  }
  /** fetch с токеном и продлением входа. */
  async function authFetch(path, opts = {}) {
    const send = () => {
      const headers = { ...(opts.headers || {}) };
      if (store.token) headers.Authorization = `Bearer ${store.token}`;
      if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
      return fetch(API + path, { ...opts, headers });
    };
    let res = await send();
    if (res.status === 401 && store.token && !path.startsWith('/auth/')) {
      if (await refreshAccess()) res = await send();
      if (res.status === 401) { logout(); showLogin(); throw new Error('Сессия истекла — войдите снова'); }
    }
    return res;
  }
  // ---- HTTP helper: attach JWT, auto-refresh, logout on 401 ----
  async function api(path, opts = {}) {
    const res = await authFetch(path, opts);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`, body = null;
      try { const j = await res.json(); body = j; msg = j.message || j.error || msg; if (Array.isArray(msg)) msg = msg.join('; '); } catch { /* ignore */ }
      const err = new Error(msg); err.status = res.status; err.body = body;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  // ---- Auth ----
  async function login(username, password) {
    const r = await api('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
    store.token = r.access;
    store.refresh = r.refresh || '';
    sessionStorage.removeItem('dc_out');
    store.user = r.user;
  }
  function logout() { store.token = ''; store.refresh = ''; store.user = null; }

  // ---- View switching ----
  function showApp() {
    $('#login-view').hidden = true;
    $('#app-view').hidden = false;
    const u = store.user;
    $('#whoami').textContent = u ? `${u.username} · ${u.roleLabel || ROLE_RU[u.role] || u.role}${u.isOwner ? ' · владелец' : ''}` : '';
    // Переходы: CRM живёт на корне домена только в публичном контуре (/db/…)
    $('#crm-link').hidden = !PREFIX;
    loadRoleList().then(() => loadUsers()); refreshHealth(); window.backupNudge?.({ api, $, el, store, saveBackup, toast });
  }
  // Встроенные роли — единственная таблица: [код, название, описание прав, «права как у» доступно]. Остальное выводится из неё.
  const BUILTIN_ROLES = [
    ["user", "наблюдатель", "Наблюдатель — только просмотр", true],
    ["manager", "менеджер", "Менеджер — заявки, счета, склад, заказы и деньги снабжения; ФОТ закрыт", true],
    ["accountant", "бухгалтер", "Бухгалтер — всё, что у менеджера, плюс ФОТ", true],
    ["director", "директор", "Директор — всё, кроме управления пользователями", true],
    ["admin", "администратор", "Администратор — полный доступ", false],
  ];
  const ROLE_RU = Object.fromEntries(BUILTIN_ROLES.map((b) => [b[0], b[1]]));
  const ROLE_HINT = Object.fromEntries(BUILTIN_ROLES.map((b) => [b[0], b[2]]));
  const FORM_ORDER = BUILTIN_ROLES.map((b) => b[0]);
  const BASE_ROLES = BUILTIN_ROLES.filter((b) => b[3]).map((b) => b[0]);
  const roleList = { items: [], loaded: false };
  const isBuiltinRole = (name) => Object.prototype.hasOwnProperty.call(ROLE_RU, name);
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  /** Название роли для людей: своё по-русски; английское из сида — русское. */
  const roleTitle = (r) => (r.label && /[а-яё]/i.test(r.label)) ? r.label : (ROLE_RU[r.name] ? cap(ROLE_RU[r.name]) : (r.label || r.name));
  function roleNameRu(name) {
    const r = roleList.items.find((x) => x.name === name);
    return r ? roleTitle(r) : (ROLE_RU[name] ? cap(ROLE_RU[name]) : name);
  }
  const customRoles = () => roleList.items.filter((r) => !isBuiltinRole(r.name) && r.baseRole)
    .sort((a, b) => (a.isActive === false) - (b.isActive === false) || roleTitle(a).localeCompare(roleTitle(b), "ru"));
  async function loadRoleList(force) {
    if (!roleList.loaded || force) {
      try { const r = await api('/roles'); roleList.items = Array.isArray(r) ? r : (r.items || []); roleList.loaded = true; }
      catch (e) { toast('Роли не загрузились: ' + e.message); }
    }
    fillRoleSelects();
    return roleList.items;
  }
  /** Выпадающие «Роль» (форма сотрудника) и фильтр списка — из GET /roles, а не зашитые варианты. */
  function fillRoleSelects() {
    const f = $("#f-role"), flt = $("#user-role-filter");
    const keepF = f.value, keepFlt = flt.value;
    // Один построитель для формы и фильтра: «Встроенные» и «Свои»; отключённые свои — в конце, в форме выбрать нельзя.
    const build = (select, forForm) => {
      const g1 = el("optgroup"); g1.label = "Встроенные";
      (forForm ? FORM_ORDER : FORM_ORDER.slice().reverse()).forEach((n) => g1.append(new Option(forForm ? ROLE_HINT[n] : roleNameRu(n), n)));
      select.append(g1);
      const own = customRoles();
      if (own.length) {
        const g2 = el("optgroup"); g2.label = "Свои";
        own.forEach((r) => {
          const off = r.isActive === false;
          const o = new Option(roleTitle(r) + " — на основе: " + cap(ROLE_RU[r.baseRole] || r.baseRole) + (off ? " (отключена)" : ""), r.name);
          if (off && forForm) o.disabled = true;
          g2.append(o);
        });
        select.append(g2);
      }
    };
    f.replaceChildren(); build(f, true);
    flt.replaceChildren(new Option("Все роли", "")); build(flt, false);
    if (keepF) f.value = keepF;
    flt.value = keepFlt;
  }
  function initTheme() {
    const b = $('#theme-btn'); if (!b || !window.dcTheme) { if (b) b.hidden = true; return; }
    $('#theme-name').textContent = window.dcTheme.name();
    b.onclick = () => { $('#theme-name').textContent = window.dcTheme.cycle(); };
  }
  initTheme();
  function showLogin() {
    $('#app-view').hidden = true;
    $('#login-view').hidden = false;
  }

  async function refreshHealth() {
    const b = $('#health-badge');
    try { await api('/health/ready'); b.textContent = 'API OK'; b.className = 'badge ok'; }
    catch { b.textContent = 'API недоступен'; b.className = 'badge bad'; }
  }

  // ---- Ведение проекта (devlog): версии, ошибки, задачи, время, документы, набор ----
  const DV = { tab: 'time', built: false };
  const DV_TABS = [['time', 'Время'], ['releases', 'Версии'], ['errors', 'Ошибки'], ['tasks', 'Задачи'], ['docs', 'Документы'], ['kit', 'Шаблоны']];
  const DV_PREFIX = { feat: 'новое', fix: 'исправление', docs: 'документы', chore: 'служебное', perf: 'ускорение', refactor: 'порядок в коде', test: 'проверки', style: 'оформление' };
  const DV_AREA = {
    pwa: 'приложение', admin: 'админка', docs: 'документы', scripts: 'скрипты', passports: 'паспорта', pult: 'пульт',
    stock: 'склад', supply: 'заявки', deploy: 'выкладка', crew: 'команда', nightshift: 'ночная смена', orders: 'заказы',
    offers: 'предложения', test: 'проверки', tests: 'проверки', products: 'изделия', showcase: 'каталог', finance: 'деньги',
    incomes: 'доходы', expenses: 'расходы', partners: 'контрагенты', auth: 'вход', roles: 'роли', users: 'пользователи',
    meta: 'схема API', work: 'производство', matching: 'сопоставление', chat: 'чат', files: 'файлы', disk: 'диск',
    common: 'общее', database: 'база', print: 'печать', 'без раздела': 'без раздела', 'без префикса': 'без типа',
  };
  const DV_ERR = { new: 'новая', in_progress: 'в работе', fixed: 'исправлена', not_bug: 'не ошибка' };
  const DV_TASK = { open: 'открыта', in_progress: 'в работе', done: 'сделана', not_bug: 'не нужна' };
  const DV_PLACE = { home: 'дом', work: 'работа' };
  const dvNice = (code, map, fallback) => {
    const k = String(code || '').toLowerCase();
    if (map[code]) return map[code];
    if (map[k]) return map[k];
    if (!k || k === 'undefined') return fallback || 'прочее';
    return fallback ? fallback.replace('%', k) : k;
  };
  const dvItems = (r) => (Array.isArray(r) ? r : (r && r.items) || []);
  const dvQs = (o) => { const p = new URLSearchParams(); Object.entries(o).forEach(([k, v]) => { if (v !== '' && v != null) p.set(k, v); }); const s = p.toString(); return s ? '?' + s : ''; };
  const dvDay = (s) => s ? new Date(s).toLocaleDateString('ru-RU') : '—';
  const dvDateTime = (s) => s ? new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
  const dvTimeOnly = (s) => s ? new Date(s).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '';
  const dvHours = (n) => (Number(n) || 0).toLocaleString('ru-RU', { maximumFractionDigits: 1 });
  const dvIso = (d) => d.toISOString().slice(0, 10);
  function dvEmpty(box, text) { box.replaceChildren(el('p', 'muted dv-empty', text)); }
  function dvTable(heads, rows) {
    const wrap = el('div', 'table-wrap'), t = el('table', 'table'), th = el('tr');
    heads.forEach((x) => th.append(el('th', x.startsWith('#') ? 'num' : '', x.replace(/^#/, ''))));
    const tb = el('tbody'); rows.forEach((r) => tb.append(r));
    const hd = el('thead'); hd.append(th); t.append(hd, tb); wrap.append(t); return wrap;
  }
  function dvTd(content, cls) { const td = el('td', cls || ''); if (content instanceof Node) td.append(content); else td.textContent = content == null ? '—' : content; return td; }
  function dvSelect(map, cur, onChange) {
    const s = el('select'); Object.entries(map).forEach(([k, v]) => s.append(new Option(v, k))); s.value = cur in map ? cur : Object.keys(map)[0];
    s.addEventListener('change', () => onChange(s.value)); return s;
  }
  function dvKpi(label, value, hint) {
    const c = el('div', 'dv-kpi');
    c.append(el('div', 'dv-kpi-v', value), el('div', 'dv-kpi-l', label));
    if (hint) c.append(el('div', 'muted small', hint));
    return c;
  }
  function openDevlog() {
    const root = $('#dv-body');
    if (!DV.built) {
      const bar = $('#dv-tabs');
      DV_TABS.forEach(([k, t]) => { const b = el('button', 'btn btn-sm dv-tab', t); b.dataset.k = k; b.addEventListener('click', () => { DV.tab = k; openDevlog(); }); bar.append(b); });
      DV.built = true;
    }
    document.querySelectorAll('.dv-tab').forEach((b) => b.classList.toggle('btn-primary', b.dataset.k === DV.tab));
    root.replaceChildren(el('p', 'muted', 'Загрузка…'));
    const fn = { releases: dvReleases, errors: () => dvItemsTab('error'), tasks: () => dvItemsTab('task'), time: dvTime, docs: dvDocs, kit: dvKit }[DV.tab];
    Promise.resolve(fn(root)).catch((e) => { root.replaceChildren(el('p', 'error', 'Не удалось загрузить. Попробуйте ещё раз.')); });
  }
  async function dvReleases(root) {
    const list = dvItems(await api('/devlog/releases'));
    if (!list.length) return dvEmpty(root, 'Версий пока нет. Они появятся после первой выкладки.');
    const feed = el('div', 'dv-feed');
    list.forEach((r) => {
      const commits = r.commits || [];
      const d = el('details', 'dv-card'), s = el('summary');
      s.append(el('b', '', r.version), el('span', 'muted', ' · ' + dvDateTime(r.date)), el('span', 'dv-sum', r.summary ? ' — ' + r.summary : ''));
      d.append(s);
      if (!commits.length) d.append(el('p', 'muted small', 'Список правок не сохранён.'));
      const ul = el('ul', 'dv-commits');
      commits.forEach((c) => {
        if (typeof c === 'string') return;
        const li = el('li'); li.append(el('span', 'dv-tag dv-tag-' + (['feat', 'fix'].includes(c.prefix) ? c.prefix : 'x'), DV_PREFIX[c.prefix] || c.prefix || 'правка'), document.createTextNode(' ' + (c.subject || '')));
        if (c.area) li.append(el('span', 'muted small', ' · ' + c.area));
        ul.append(li);
      });
      if (ul.children.length) d.append(ul);
      feed.append(d);
    });
    root.replaceChildren(feed);
  }
  async function dvItemsTab(type) {
    const root = $('#dv-body'), isErr = type === 'error', MAP = isErr ? DV_ERR : DV_TASK;
    const fl = el('div', 'filters'), st = el('select'), q = el('input');
    st.append(new Option('Все статусы', '')); Object.entries(MAP).forEach(([k, v]) => st.append(new Option(v, k)));
    q.placeholder = 'Поиск по тексту или разделу'; fl.append(st, q);
    const out = el('div'); root.replaceChildren(fl, out);
    let tm = null;
    const load = async () => {
      out.replaceChildren(el('p', 'muted', 'Загрузка…'));
      const rows = dvItems(await api('/devlog/items' + dvQs({ type, status: st.value, search: q.value.trim() })));
      if (!rows.length) return dvEmpty(out, isErr ? 'Ошибок нет — это хорошо. Новые попадут сюда после выкладки.' : 'Задач не найдено. Попробуйте сменить фильтр.');
      const trs = rows.map((r) => {
        const tr = el('tr'), status = r.status || (isErr ? 'new' : 'open');
        const t = el('div'); t.append(el('div', '', r.title || '—'));
        if (isErr && r.returned) t.append(el('span', 'dv-tag dv-tag-back', 'вернулась'));
        tr.append(dvTd(t), dvTd(r.area || '—'));
        if (isErr) tr.append(dvTd(r.count ?? r.occurrences ?? 1, 'num'), dvTd(dvDay(r.firstAt || r.createdAt)), dvTd(dvDay(r.lastAt || r.updatedAt)));
        else tr.append(dvTd(dvDay(r.createdAt)), dvTd(r.closedAt ? dvDay(r.closedAt) : '—'));
        const sel = dvSelect(MAP, status, async (v) => {
          sel.disabled = true;
          try { await api('/devlog/items/' + r.id, { method: 'PATCH', body: JSON.stringify({ status: v }) }); toast('Статус сохранён'); await load(); }
          catch (e) { toast(e.message); sel.disabled = false; }
        });
        const c = el('div'); c.append(sel);
        if (isErr && status === 'fixed' && r.refs && r.refs.fixVersion) c.append(el('div', 'muted small', 'в ' + r.refs.fixVersion));
        tr.append(dvTd(c));
        return tr;
      });
      out.replaceChildren(dvTable(isErr ? ['Что случилось', 'Раздел', '#Раз', 'Впервые', 'Последний раз', 'Статус'] : ['Задача', 'Раздел', 'Создана', 'Закрыта', 'Статус'], trs));
    };
    const safe = () => load().catch((e) => out.replaceChildren(el('p', 'error', 'Не удалось загрузить. Попробуйте ещё раз.')));
    st.addEventListener('change', safe); q.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(safe, 300); });
    await load();
  }
  const dvLabel = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); return m ? m[3] + '.' + m[2] : s; };
  function dvBars(data, title) {
    const box = el('div', 'dv-chart'); box.append(el('h3', '', title));
    if (!data.length) { box.append(el('p', 'muted small', 'Нет данных за период.')); return box; }
    const W = 520, H = 180, pad = 28, max = Math.max(...data.map((d) => d.v), 1), bw = (W - pad) / data.length;
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H + 40}`); svg.setAttribute('class', 'dv-svg'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', title + ': ' + data.map((d) => d.l + ' — ' + dvHours(d.v) + ' ч').join('; '));
    const mk = (n, a, t) => { const e = document.createElementNS(NS, n); Object.entries(a).forEach(([k, v]) => e.setAttribute(k, v)); if (t != null) e.textContent = t; return e; };
    svg.append(mk('line', { x1: pad - 4, y1: H, x2: W, y2: H, class: 'dv-axis' }));
    const maxLbl = Math.max(6, Math.floor(bw / 7));
    data.forEach((d, i) => {
      const bh = Math.max(2, (d.v / max) * (H - 20)), x = pad + i * bw;
      const full = String(d.l), short = full.length > maxLbl ? full.slice(0, Math.max(4, maxLbl - 1)) + '…' : full;
      const tip = `${full}: ${dvHours(d.v)} ч`;
      const r = mk('rect', { x: x + 3, y: H - bh, width: Math.max(4, bw - 8), height: bh, rx: 3, class: 'dv-bar' }); r.append(mk('title', {}, tip));
      const lbl = mk('text', { x: x + bw / 2, y: H + 16, 'text-anchor': 'middle', class: 'dv-lbl' }, short); lbl.append(mk('title', {}, tip));
      svg.append(r, mk('text', { x: x + bw / 2, y: H - bh - 4, 'text-anchor': 'middle', class: 'dv-val' }, dvHours(d.v)), lbl);
    });
    box.append(svg); return box;
  }
  async function dvTime(root) {
    const now = new Date();
    const fl = el('div', 'filters'), presets = el('div', 'dv-presets');
    const a = el('input'), b = el('input'), m = el('input');
    a.type = 'date'; b.type = 'date'; m.type = 'checkbox'; m.checked = true;
    a.className = b.className = 'dv-date';
    let preset = 'all';
    const setRange = (key) => {
      preset = key;
      if (key === 'all') { a.value = ''; b.value = ''; }
      else {
        const days = key === '7' ? 7 : 30;
        a.value = dvIso(new Date(now.getTime() - days * 864e5));
        b.value = dvIso(now);
      }
      Array.from(presets.children).forEach((btn) => btn.classList.toggle('btn-primary', btn.dataset.k === key));
    };
    [['all', 'Всё время'], ['30', '30 дней'], ['7', '7 дней']].forEach(([k, t]) => {
      const btn = el('button', 'btn btn-sm', t); btn.type = 'button'; btn.dataset.k = k;
      btn.addEventListener('click', () => { setRange(k); safe(); });
      presets.append(btn);
    });
    setRange('all');
    const ml = el('label', 'dv-chk'); ml.append(m, document.createTextNode(' учитывать ваши часы'));
    fl.append(presets, el('label', '', 'С'), a, el('label', '', 'по'), b, ml);
    const hint = el('p', 'muted small dv-method', 'Как считаем: правки с паузой меньше 2 часов — одна сессия; часы = от первой до последней правки + 0,5 ч. День без коммитов не виден. Место — по эстафете 🏠 / 🏢 в конце коммита.');
    const out = el('div'); root.replaceChildren(hint, fl, out);
    const load = async () => {
      out.replaceChildren(el('p', 'muted', 'Загрузка…'));
      const range = {};
      if (a.value) range.from = a.value;
      if (b.value) range.to = b.value;
      const [st, ss] = await Promise.all([
        api('/devlog/stats' + dvQs({ ...range, manual: m.checked ? 1 : '' })),
        api('/devlog/sessions' + dvQs({ ...range, limit: 200 })),
      ]);
      const sessions = dvItems(ss);
      if (!sessions.length && !(st && st.totalHours)) return dvEmpty(out, 'За этот период работы не видно. Выберите другие даты или «Всё время».');
      const eff = (s) => (m.checked && s.manualHours != null ? Number(s.manualHours) : Number(s.hours)) || 0;
      let homeH = 0, workH = 0, unkH = 0, manualN = 0;
      sessions.forEach((s) => {
        const h = eff(s);
        if (s.manualHours != null) manualN++;
        if (s.place === 'home') homeH += h;
        else if (s.place === 'work') workH += h;
        else unkH += h;
      });
      const placeVal = el('div', 'dv-kpi-split');
      placeVal.append(el('div', '', 'дом ' + dvHours(homeH)), el('div', '', 'работа ' + dvHours(workH)));
      const placeCard = el('div', 'dv-kpi');
      placeCard.append(placeVal, el('div', 'dv-kpi-l', 'Дом и работа'));
      placeCard.append(el('div', 'muted small', unkH ? ('без метки: ' + dvHours(unkH) + ' ч') : (manualN ? ('ваших часов: ' + manualN) : 'по эстафете в коммите')));
      const kpis = el('div', 'dv-kpis');
      kpis.append(
        dvKpi('Часов всего', dvHours(st.totalHours), st.note || 'оценка ±30–40 %'),
        dvKpi('Сессий', String(st.sessions ?? sessions.length), 'пауза между правками < 2 ч'),
        dvKpi('Правок', String(st.commits ?? 0), 'коммитов в периоде'),
        placeCard,
      );
      const weekObj = (Array.isArray(st.byWeek) ? st.byWeek : []).map((x) => ({ l: dvLabel(String(x.week || '')), v: Number(x.hours) || 0 }));
      const areaObj = (Array.isArray(st.byArea) ? st.byArea : []).map((x) => ({ l: dvNice(String(x.area || ''), DV_AREA, 'раздел «%»'), v: Number(x.hours) || 0 })).sort((p, q) => q.v - p.v).slice(0, 8);
      const prefixObj = (Array.isArray(st.byPrefix) ? st.byPrefix : []).map((x) => ({ l: dvNice(String(x.prefix || ''), DV_PREFIX, 'прочее'), v: Number(x.hours) || 0 })).slice(0, 6);
      const placeBars = [
        { l: 'дом', v: Math.round(homeH * 100) / 100 },
        { l: 'работа', v: Math.round(workH * 100) / 100 },
        { l: 'без метки', v: Math.round(unkH * 100) / 100 },
      ].filter((x) => x.v > 0);
      const charts = el('div', 'dv-charts');
      charts.append(
        dvBars(weekObj, 'Часы по неделям'),
        dvBars(areaObj, 'Часы по разделам'),
        dvBars(placeBars, 'Дом и работа'),
        dvBars(prefixObj, 'По типу правок'),
      );
      const trs = sessions.map((s) => {
        const tr = el('tr'), inp = el('input'); inp.type = 'number'; inp.min = '0'; inp.step = '0.5'; inp.className = 'dv-hours';
        inp.value = s.manualHours ?? ''; inp.placeholder = dvHours(s.hours);
        const save = el('button', 'btn btn-sm', 'Сохранить');
        save.addEventListener('click', async () => {
          save.disabled = true;
          try { await api('/devlog/sessions/' + s.id, { method: 'PATCH', body: JSON.stringify({ manualHours: inp.value === '' ? null : Number(inp.value) }) }); toast('Часы сохранены'); await load(); }
          catch (e) { toast(e.message); save.disabled = false; }
        });
        const cell = el('div', 'dv-edit'); cell.append(inp, save);
        const when = el('div');
        when.append(el('div', '', dvDay(s.start)));
        const span = [dvTimeOnly(s.start), dvTimeOnly(s.end)].filter(Boolean).join('–');
        if (span) when.append(el('div', 'muted small', span));
        const est = el('div');
        est.append(el('div', 'num', dvHours(s.hours)));
        if (s.manualHours != null) est.append(el('div', 'muted small', 'ваши ' + dvHours(s.manualHours)));
        tr.append(dvTd(when), dvTd(est, 'num'), dvTd(s.commits ?? '—', 'num'), dvTd(DV_PLACE[s.place] || '—'), dvTd(cell));
        return tr;
      });
      out.replaceChildren(kpis, charts, el('h3', 'dv-h', 'Рабочие сессии'), trs.length ? dvTable(['Когда', '#Часы (оценка)', '#Правок', 'Место', 'Ваши часы'], trs) : el('p', 'muted', 'Сессий нет.'));
    };
    const safe = () => load().catch((e) => out.replaceChildren(el('p', 'error', 'Не удалось загрузить. Попробуйте ещё раз.')));
    [a, b].forEach((x) => x.addEventListener('change', () => {
      preset = 'custom';
      Array.from(presets.children).forEach((btn) => btn.classList.remove('btn-primary'));
      safe();
    }));
    m.addEventListener('change', safe);
    await load();
  }
  async function dvDocs(root) {
    const fl = el('div', 'filters'), q = el('input'); q.placeholder = 'Найти документ по названию или тексту'; fl.append(q);
    const out = el('div', 'dv-docs'), list = el('div'), view = el('pre', 'dv-text'); view.hidden = true;
    out.append(list, view); root.replaceChildren(fl, out);
    const KIND = { checklist: 'чек-лист', tz: 'ТЗ', audit: 'аудит', history: 'история' };
    const load = async () => {
      const rows = dvItems(await api('/devlog/docs' + dvQs({ search: q.value.trim() })));
      if (!rows.length) { dvEmpty(list, 'Архив пуст. Закрытые чек-листы и ТЗ появятся здесь после выкладки.'); return; }
      list.replaceChildren(...rows.map((d) => {
        const b = el('button', 'dv-doc'); b.append(el('b', '', d.title || d.path), el('span', 'muted small', ' · ' + (KIND[d.kind] || d.kind || '') + (d.closedAt ? ' · закрыт ' + dvDay(d.closedAt) : '')));
        b.addEventListener('click', async () => {
          view.hidden = false; view.textContent = 'Загрузка…';
          try { const full = await api('/devlog/docs/' + d.id); view.textContent = full.text || '(пусто)'; } catch (e) { view.textContent = e.message; }
        });
        return b;
      }));
    };
    let tm = null; q.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(() => load().catch((e) => toast(e.message)), 300); });
    await load();
  }
  function dvKit(root) {
    const box = el('div', 'dv-kit');
    box.append(el('p', '', 'Шаблоны для нового проекта: роли агентов, процессы (скиллы), шаблоны CLAUDE.md и AGENTS.md, образцы законов и дизайн-системы и готовый стартовый промт.'),
      el('p', 'muted small', 'Без данных, паролей, адресов серверов и кода. Только то, что переносится как есть.'));
    const btn = el('button', 'btn btn-primary', 'Скачать шаблоны проекта'), note = el('span', 'muted small');
    btn.addEventListener('click', async () => {
      btn.disabled = true; note.textContent = 'Готовим…';
      try {
        const res = await authFetch('/devlog/kit/download');
        if (res.status === 404) { note.textContent = 'Набор появится после первой выкладки.'; return; }
        if (!res.ok) { let m = 'Не удалось скачать набор'; try { m = (await res.json()).message || m; } catch { /* не JSON */ } throw new Error(m); }
        const blob = await res.blob(), a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = 'project-kit.zip'; document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000); note.textContent = ''; toast('Набор сохранён');
      } catch (e) { note.textContent = ''; toast(e.message); } finally { btn.disabled = false; }
    });
    const row = el('div', 'filters'); row.append(btn, note); box.append(row); root.replaceChildren(box);
  }

  // ---- Tabs ----
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
    document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.id !== `tab-${t.dataset.tab}`; });
    if (t.dataset.tab === 'keys') loadKeys();
    if (t.dataset.tab === 'roles') loadRoles();
    if (t.dataset.tab === 'tables') loadCollections();
    if (t.dataset.tab === 'connect') loadConnect();
    if (t.dataset.tab === 'audit') { auditState.page = 1; loadAudit(); }
    if (t.dataset.tab === 'server') serverIdle();
    if (t.dataset.tab === 'devlog') openDevlog();
    if (t.dataset.tab === 'questions') window.dcExceptionReview.open($('#tab-questions'), { api, el, toast }, store.user, location.origin + API);
    if (t.dataset.tab === 'control' && window.dcControl) window.dcControl.open($('#control-root'), { api, el, toast });
    if (t.dataset.tab === 'switch' && window.dcSwitch) window.dcSwitch.open($('#switch-root'), { api, el, toast });
  }));

  // ---- Users ----
  const userState = { page: 1, limit: 20, search: '', role: '' };
  async function loadUsers() {
    const tbody = $('#users-table tbody'); tbody.replaceChildren();
    const q = new URLSearchParams({ page: userState.page, limit: userState.limit });
    if (userState.search) q.set('search', userState.search);
    if (userState.role) q.set('role', userState.role);
    try {
      // СВ-6: какой сотрудник связан со входом (связать — «Рабочее место → Управление → Сотрудники»)
      const [r, links] = await Promise.all([api('/admin/users?' + q), api('/staff/logins').catch(() => ({ items: [] }))]);
      const person = new Map((links.items || []).map((l) => [l.userId, l.personName]));
      (r.items || []).forEach((u) => tbody.append(userRow(u, person.get(userId(u)))));
      const pages = Math.max(1, Math.ceil((r.total || 0) / userState.limit));
      $('#users-page').textContent = `стр. ${userState.page} / ${pages} · всего ${r.total || 0}`;
      $('#users-prev').disabled = userState.page <= 1;
      $('#users-next').disabled = userState.page >= pages;
    } catch (e) { toast(e.message); }
  }
  /**
   * API отдаёт пользователей и ключи с полем `id` (mongoose virtual), НЕ `_id`.
   * Раньше здесь читался только `u._id`, из-за чего «Изменить» теряла id
   * (диалог уходил в создание нового), а «Сброс пароля» и «Удалить» шли на
   * /admin/users/undefined → CastError → 500.
   */
  function userId(u) { return (u && (u.id || u._id)) || ''; }

  function userRow(u, personName) {
    const tr = el('tr');
    tr.append(el('td', '', u.username), el('td', '', u.displayName || '—'), el('td', '', u.email || '—'),
      el('td', '', roleNameRu(u.role)), el('td', personName ? '' : 'muted', personName || 'не связан'), el('td', '', u.isActive ? 'да' : 'нет'), el('td', '', fmtDate(u.createdAt)));
    const td = el('td');
    const edit = el('button', 'btn btn-sm', 'Изменить'); edit.onclick = () => openUserDialog(u);
    const reset = el('button', 'btn btn-sm', 'Сброс пароля'); reset.onclick = () => resetPassword(u);
    const del = el('button', 'btn btn-sm btn-danger', 'Удалить'); del.onclick = () => deleteUser(u);
    td.append(edit, reset, del); tr.append(td);
    return tr;
  }
  function openUserDialog(u) {
    $('#user-dialog-title').textContent = u ? 'Изменить пользователя' : 'Новый пользователь';
    $('#user-id').value = userId(u);
    $('#f-username').value = u?.username || '';
    $('#f-displayName').value = u?.displayName || '';
    $('#f-email').value = u?.email || '';
    const fr = $('#f-role');
    // Роль сотрудника, которой нет в списке (выключена/удалена), — показать как есть, чтобы не подменить молча.
    if (u?.role && ![...fr.options].some((o) => o.value === u.role)) fr.append(new Option(roleNameRu(u.role) + ' (отключена)', u.role));
    fr.value = u?.role || 'manager';

    $('#f-password').value = '';
    $('#f-password-wrap').hidden = !!u; // пароль только при создании
    $('#f-username').disabled = !!u;    // логин не меняем
    // СВ-6: при создании входа — сразу связать с сотрудником (без связи не приходят уведомления зон)
    $('#f-person-wrap').hidden = !!u;
    $('#f-person-hint').hidden = !!u;
    if (!u) fillPersons();
    $('#user-form-error').hidden = true;
    $('#user-dialog').showModal();
  }
  async function fillPersons() {
    const sel = $('#f-person');
    sel.replaceChildren(new Option('Создать нового сотрудника (по имени)', '__new__'), new Option('Не связывать с сотрудником', ''));
    try {
      const r = await api('/staff');
      (r.items || []).filter((p) => !p.hasLogin).forEach((p) => sel.append(new Option(p.name, p.id)));
    } catch { /* список сотрудников не загрузился — останутся «создать» и «не связывать» */ }
  }
  async function saveUser(ev) {
    ev.preventDefault();
    const id = $('#user-id').value;
    const body = { displayName: $('#f-displayName').value || undefined, email: $('#f-email').value || undefined, role: $('#f-role').value };
    try {
      if (id) { await api('/admin/users/' + id, { method: 'PATCH', body: JSON.stringify(body) }); }
      else {
        body.username = $('#f-username').value;
        body.password = $('#f-password').value;
        const created = await api('/admin/users', { method: 'POST', body: JSON.stringify(body) });
        const pid = $('#f-person').value, uid = userId(created);
        try {
          if (pid === '__new__') await api('/staff/from-login', { method: 'POST', body: JSON.stringify({ userId: uid }) });
          else if (pid) await api(`/staff/${pid}/login`, { method: 'PUT', body: JSON.stringify({ userId: uid }) });
        } catch (e) { toast('Вход создан, но сотрудник не связан: ' + e.message); }
      }
      $('#user-dialog').close(); loadUsers();
    } catch (e) { const p = $('#user-form-error'); p.textContent = e.message; p.hidden = false; }
  }
  async function resetPassword(u) {
    const pw = prompt(`Новый пароль для «${u.username}»:`);
    if (!pw) return;
    try { await api(`/admin/users/${userId(u)}/reset-password`, { method: 'POST', body: JSON.stringify({ newPassword: pw }) }); toast('Пароль изменён'); }
    catch (e) { toast(e.message); }
  }
  async function deleteUser(u) {
    if (!confirm(`Удалить пользователя «${u.username}»?`)) return;
    try { await api('/admin/users/' + userId(u), { method: 'DELETE' }); loadUsers(); }
    catch (e) { toast(e.message); }
  }

  // ---- API keys ----
  async function loadKeys() {
    const tbody = $('#keys-table tbody'); tbody.replaceChildren();
    try {
      const list = await api('/desktop/pairing-keys');
      if (!list || !list.length) { const tr = el('tr'); const td = el('td', 'muted', 'Ключей нет'); td.colSpan = 7; tr.append(td); tbody.append(tr); return; }
      list.forEach((k) => tbody.append(keyRow(k)));
    } catch (e) { toast(e.message); }
  }
  const CP = window.DcConnectPrompt;
  let lastIssuedKey = null; // Метаданные последней выдачи для файла, без секрета.
  const promptMeta = (meta) => ({ ...meta, apiPath: API });
  const downloadKeyPromptFile = (meta) => CP.downloadManagerFile(promptMeta(meta));
  function scopeText(scope) {
    if (scope === null) return 'Доступ заблокирован';
    const access = CP.ACCESS_LABEL[scope?.access ?? 'full'];
    if (scope?.apps?.length) return access + ' · ' + scope.apps.join(', ');
    return access;
  }
  function keyRow(k) {
    const tr = el('tr');
    tr.append(el('td', '', k.label || k.tokenPrefix || '—'), el('td', '', scopeText(k.scope)), el('td', '', k.ttl || '—'),
      el('td', '', fmtDate(k.createdAt)), el('td', '', k.revokedAt ? fmtDate(k.revokedAt) : '—'), el('td', '', fmtDate(k.lastUsedAt)));
    const td = el('td');
    if (!k.revokedAt && k.scope !== null) {
      const dl = el('button', 'btn btn-sm', 'Скачать инструкцию');
      dl.onclick = () => {
        downloadKeyPromptFile({ label: k.label, access: k.scope?.access ?? 'full', apps: k.scope?.apps });
        toast('Инструкция скачана');
      };
      td.append(dl);
    }
    if (!k.revokedAt) { const rv = el('button', 'btn btn-sm btn-danger', 'Отозвать'); rv.onclick = () => revokeKey(k); td.append(rv); }
    tr.append(td); return tr;
  }
  async function revokeKey(k) {
    if (!confirm(`Отозвать ключ «${k.label || k.tokenPrefix}»?`)) return;
    try { await api(`/desktop/pairing-keys/${k._id || k.id}/revoke`, { method: 'POST' }); loadKeys(); }
    catch (e) { toast(e.message); }
  }
  const keyAccessHelp = {
    app: 'Чтение и запись в одном приложении. Общая база закрыта.',
    read: 'Чтение общей базы в пределах прав выдавшего. Изменения закрыты.',
    write: 'Ключ может менять рабочие данные общей базы в пределах прав выдавшего.',
    full: 'Ключ получает все доступы выдавшего, включая администрирование.',
  };
  function updateKeyScopeForm() {
    const access = $('#k-access').value;
    const oneApp = access === 'app';
    const input = $('#k-apps');
    $('#k-access-help').textContent = keyAccessHelp[access];
    $('#k-apps-label').textContent = oneApp ? 'Имя приложения' : 'Приложения, если нужно ограничить хранилище приложений';
    input.placeholder = oneApp ? 'Например, inventory' : 'Через запятую, например inventory, tasks';
    input.required = oneApp;
    input.maxLength = oneApp ? 40 : 2200;
  }
  function openKeyDialog() {
    $('#k-label').value = ''; $('#k-ttl').value = '7d'; $('#k-access').value = 'app'; $('#k-apps').value = '';
    updateKeyScopeForm();
    $('#k-apiBaseUrl').value = location.origin + PREFIX; $('#key-form-error').hidden = true; $('#key-dialog').showModal();
  }
  async function createKey(ev) {
    ev.preventDefault();
    try {
      const scope = { access: $('#k-access').value };
      const raw = $('#k-apps').value.trim().toLowerCase();
      if (scope.access === 'app' && !CP.isAppName(raw)) throw new Error('Укажите одно имя: до 40 латинских букв и цифр, первая — буква.');
      const apps = [...new Set(raw.split(',').map((name) => name.trim()).filter(Boolean))];
      if (apps.length) scope.apps = apps;
      const label = $('#k-label').value;
      const r = await api('/desktop/pairing-keys', { method: 'POST', body: JSON.stringify({ label, ttl: $('#k-ttl').value, apiBaseUrl: $('#k-apiBaseUrl').value, scope }) });
      lastIssuedKey = { label, access: scope.access, apps };
      $('#key-dialog').close(); $('#key-shown-value').textContent = r.apiKey; $('#key-shown-dialog').showModal();
      loadKeys();
    } catch (e) { const p = $('#key-form-error'); p.textContent = e.message; p.hidden = false; }
  }
  // ---- Tables (справочник коллекций) ----
  const colState = { items: [], categories: [], search: '', cache: new Map() };
  /** Русские подписи типов таблиц (бейдж рядом с именем). */
  const KIND_LABEL = { core: 'действующая', link: 'связевая', crm: 'CRM kppdf', shared: 'общая с CRM', app: 'приложение' };

  async function loadCollections(force = false) {
    const tbody = $('#cols-table tbody');
    if (!force && colState.items.length) { renderCollections(); return; }
    tbody.replaceChildren();
    const ph = el('tr'); const ptd = el('td', 'muted', 'Загрузка…'); ptd.colSpan = 6; ph.append(ptd); tbody.append(ph);
    try {
      const r = await api('/admin/collections');
      colState.items = r.items || [];
      colState.categories = r.categories || [];
      renderCollections();
      renderTablesSummary();
    } catch (e) { tbody.replaceChildren(); toast(e.message); }
  }

  /** Легенда над таблицей: всего + разбивка по типам (оставить / удалить). */
  function renderTablesSummary() {
    const wrap = $('#tables-summary'); if (!wrap) return;
    const counts = { core: 0, link: 0, crm: 0, shared: 0, app: 0 };
    colState.items.forEach((c) => { counts[c.kind] = (counts[c.kind] || 0) + 1; });

    wrap.replaceChildren();
    const total = el('span', 'sum-pill sum-total');
    total.append(el('b', '', String(colState.items.length)), el('span', '', 'таблиц всего'));
    wrap.append(total);

    const pill = (kind, label) => {
      const p = el('span', 'sum-pill k-' + kind);
      p.append(el('i', 'dot'), el('b', '', String(counts[kind] || 0)), el('span', '', label));
      wrap.append(p);
    };
    pill('core', 'действующих');
    pill('link', 'связевых');
    pill('app', 'данных приложений');
    pill('shared', 'общих с CRM (не удаляются)');
    pill('crm', 'таблиц CRM kppdf (не удаляются)');

    wrap.append(el('span', 'sum-hint',
      'действующая — есть модуль-код · связевая — вложена в основные таблицы · приложение — данные из /api/apps (можно удалить) · CRM kppdf — таблицы CRM на общей базе (удалять нельзя)'));
  }

  function renderCollections() {
    const tbody = $('#cols-table tbody'); tbody.replaceChildren();
    const s = colState.search.toLowerCase();
    const items = colState.items.filter((c) =>
      !s || c.name.toLowerCase().includes(s) || (c.description || '').toLowerCase().includes(s));
    $('#cols-summary').textContent = items.length
      ? `${items.length} из ${colState.items.length} · записей суммарно ${items.reduce((a, c) => a + c.count, 0).toLocaleString('ru-RU')}`
      : '';
    if (!items.length) {
      const tr = el('tr'); const td = el('td', 'muted', 'Ничего не найдено'); td.colSpan = 6; tr.append(td); tbody.append(tr);
      return;
    }

    // Группировка по категориям (порядок — из ответа API); категории без
    // совпадений пропускаются, чтобы поиск работал по всему списку.
    const byCat = new Map();
    items.forEach((c) => {
      const id = c.category || 'unknown';
      if (!byCat.has(id)) byCat.set(id, []);
      byCat.get(id).push(c);
    });
    const ordered = colState.categories.filter((cat) => byCat.has(cat.id));
    byCat.forEach((_, id) => { if (!ordered.some((c) => c.id === id)) ordered.push({ id, label: id }); });

    ordered.forEach((cat) => {
      const rows = byCat.get(cat.id).slice().sort((a, b) => a.name.localeCompare(b.name));
      tbody.append(catRow(cat, rows.length));
      rows.forEach((c) => {
        const main = colRow(c), detail = detailRow();
        main.addEventListener('click', () => toggleCol(c, main, detail));
        tbody.append(main, detail);
      });
    });
  }

  /** Строка-заголовок категории (на всю ширину таблицы). */
  function catRow(cat, n) {
    const tr = el('tr', 'cat-row' + (cat.crm ? ' legacy' : ''));
    const td = el('td'); td.colSpan = 6;
    td.append(el('span', 'cat-label', cat.label), el('span', 'cat-count', String(n)));
    tr.append(td);
    return tr;
  }

  function colRow(c) {
    const tr = el('tr', 'col-row');
    tr.append(el('td', 'col-caret', '▸'));

    const nameTd = el('td');
    nameTd.append(el('span', 'col-name', c.name));
    const kind = c.kind || 'core';
    nameTd.append(el('span', 'kind kind-' + kind, KIND_LABEL[kind] || kind));
    tr.append(nameTd);

    // Русское описание — сразу после имени (основная колонка для чтения).
    const doc = el('td', 'col-doc', c.description || '—');
    if (!c.description) doc.classList.add('muted');
    tr.append(doc);

    tr.append(el('td', 'num', c.count.toLocaleString('ru-RU')));
    tr.append(el('td', 'num', String(c.fieldCount)));
    tr.append(el('td', 'muted small', (c.keyFields || []).map((f) => f.name).join(', ') || '—'));
    return tr;
  }

  function detailRow() {
    const tr = el('tr', 'col-detail'); tr.hidden = true;
    const td = el('td', 'col-detail-cell'); td.colSpan = 6;
    tr.append(td);
    return tr;
  }

  async function toggleCol(c, main, detail) {
    const caret = main.querySelector('.col-caret');
    if (!detail.hidden) { detail.hidden = true; main.classList.remove('open'); caret.textContent = '▸'; return; }
    main.classList.add('open'); caret.textContent = '▾';

    const td = detail.querySelector('.col-detail-cell');
    const cached = colState.cache.get(c.name);
    if (cached) { renderColDetail(td, cached); detail.hidden = false; return; }

    td.replaceChildren(el('p', 'muted', 'Загрузка полей…'));
    detail.hidden = false;
    try {
      const d = await api('/admin/collections/' + encodeURIComponent(c.name) + '?sample=200');
      colState.cache.set(c.name, d);
      renderColDetail(td, d);
    } catch (e) {
      td.replaceChildren(el('p', 'error', 'Ошибка: ' + e.message));
    }
  }

  function renderColDetail(td, d) {
    td.replaceChildren();
    if (d.description) {
      const p = el('p', 'col-desc');
      p.append(document.createTextNode(d.description));
      const kind = d.kind || 'core';
      p.append(el('span', 'kind kind-' + kind, KIND_LABEL[kind] || kind));
      td.append(p);
    }
    td.append(el('p', 'muted small',
      `Записей: ${d.count.toLocaleString('ru-RU')} · проанализировано семпла: ${d.sampled}` +
      (d.truncated ? ' · показаны первые 400 полей' : '')));

    // Зона удаления — только для остатков и данных приложений (P1). Backend дополнительно
    // не пустит ни действующие, ни связевые таблицы, ни неизвестные имена.
    if (d.kind === 'app') {
      const bar = el('div', 'danger-zone');
      const btn = el('button', 'btn btn-danger', `Удалить коллекцию «${d.name}»`);
      btn.type = 'button';
      btn.addEventListener('click', (ev) => { ev.stopPropagation(); dropCollection(d); });
      bar.append(btn, el('span', 'danger-note',
        'Необратимо: коллекция исчезнет вместе с записями. Действующие и связевые таблицы удалить нельзя.'));
      td.append(bar);
    }

    // Переключатель: структура полей / сами записи (A2)
    const sw = el('div', 'cx-langs view-switch');
    const bFields = el('button', 'btn btn-sm cx-lang active', 'Поля'); bFields.type = 'button';
    const bDocs = el('button', 'btn btn-sm cx-lang', 'Записи (' + d.count.toLocaleString('ru-RU') + ')'); bDocs.type = 'button';
    sw.append(bFields, bDocs);
    const docsBox = el('div', 'docs-box'); docsBox.hidden = true;
    let docsLoaded = false;
    bFields.addEventListener('click', (ev) => { ev.stopPropagation(); bFields.classList.add('active'); bDocs.classList.remove('active'); wrap.hidden = false; docsBox.hidden = true; });
    bDocs.addEventListener('click', (ev) => {
      ev.stopPropagation(); bDocs.classList.add('active'); bFields.classList.remove('active'); wrap.hidden = true; docsBox.hidden = false;
      if (!docsLoaded) { docsLoaded = true; renderDocsViewer(docsBox, d.name); }
    });
    td.append(sw, docsBox);

    const wrap = el('div', 'table-wrap sub-wrap');
    const t = el('table', 'table sub-table');
    const thead = el('thead');
    const hr = el('tr');
    ['Поле', 'Тип', 'Заполненность', 'Пример'].forEach((h) => hr.append(el('th', '', h)));
    thead.append(hr); t.append(thead);
    const tb = el('tbody');
    (d.fields || []).forEach((f) => {
      const tr = el('tr');
      tr.append(el('td', '', f.path));
      const typeTd = el('td');
      typeTd.append(el('span', 'type-pill', f.types.join(' | ')));
      tr.append(typeTd);
      const barTd = el('td');
      const pct = Math.round(f.completeness * 100);
      const bar = el('div', 'bar');
      const fill = el('i'); fill.style.width = pct + '%';
      if (pct < 60) fill.classList.add('low');
      bar.append(fill);
      const pctSpan = el('span', 'muted small', ' ' + pct + '%');
      barTd.append(bar, pctSpan);
      tr.append(barTd);
      const ex = f.example === undefined || f.example === null ? '—' : (typeof f.example === 'object' ? JSON.stringify(f.example) : String(f.example));
      tr.append(el('td', 'small example-cell', ex));
      tb.append(tr);
    });
    t.append(tb); wrap.append(t); td.append(wrap);
  }

  // ---- A2: просмотр записей коллекции (только чтение; секреты маскирует сервер) ----
  function shortVal(v) {
    if (v === null || v === undefined) return '—';
    if (Array.isArray(v)) return `[${v.length}]`;
    if (typeof v === 'object') { const s = JSON.stringify(v); return s.length > 60 ? s.slice(0, 60) + '…' : s; }
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) { const d = new Date(s); if (!isNaN(d)) return d.toLocaleString('ru-RU'); }
    return s.length > 60 ? s.slice(0, 60) + '…' : s;
  }

  function renderDocsViewer(box, name) {
    const st = { page: 1, limit: 20, deleted: 'exclude', q: '' };
    box.replaceChildren();
    const bar = el('form', 'filters docs-bar');
    const q = el('input'); q.placeholder = 'Поиск: имя, логин, артикул, email… или id';
    const del = el('select');
    [['exclude', 'Без удалённых'], ['include', 'Все'], ['only', 'Только удалённые']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; del.append(o); });
    const go = el('button', 'btn btn-primary', 'Найти'); go.type = 'submit';
    bar.append(q, del, go);
    const info = el('p', 'muted small', '');
    const wrap = el('div', 'table-wrap sub-wrap');
    const pager = el('div', 'pager');
    const prev = el('button', 'btn btn-sm', '← Назад'); prev.type = 'button';
    const pageInfo = el('span', 'muted small', '');
    const next = el('button', 'btn btn-sm', 'Вперёд →'); next.type = 'button';
    pager.append(prev, pageInfo, next);
    box.append(bar, info, wrap, pager);

    async function load() {
      wrap.replaceChildren(el('p', 'muted', 'Загрузка записей…'));
      const qs = new URLSearchParams({ page: st.page, limit: st.limit, deleted: st.deleted });
      if (st.q) qs.set('q', st.q);
      let r;
      try { r = await api('/admin/collections/' + encodeURIComponent(name) + '/docs?' + qs); }
      catch (e) { wrap.replaceChildren(el('p', 'error', 'Ошибка: ' + e.message)); return; }
      const pages = Math.max(1, Math.ceil(r.total / r.limit));
      info.textContent = `Найдено: ${r.total.toLocaleString('ru-RU')} · сначала новые · секретные поля скрыты (***) · нажмите строку, чтобы увидеть запись целиком`;
      pageInfo.textContent = ` стр. ${r.page} / ${pages} `;
      prev.disabled = r.page <= 1; next.disabled = r.page >= pages;
      if (!r.items.length) { wrap.replaceChildren(el('p', 'muted', 'Записей нет')); return; }

      // Колонки: _id + самые частые поля страницы (служебные — в конец не берём)
      const freq = new Map();
      r.items.forEach((d) => Object.keys(d).forEach((k) => { if (!['_id', 'id', '__v', 'deletedAt', 'updatedAt'].includes(k)) freq.set(k, (freq.get(k) || 0) + 1); }));
      const prefer = ['name', 'title', 'label', 'username', 'article', 'email', 'status', 'createdAt'];
      const cols = ['_id', ...[...freq.keys()].sort((a, b) => (prefer.indexOf(b) > -1) - (prefer.indexOf(a) > -1) || freq.get(b) - freq.get(a)).slice(0, 6)];

      const t = el('table', 'table sub-table docs-table');
      const hr = el('tr'); cols.forEach((c) => hr.append(el('th', '', c)));
      const thead = el('thead'); thead.append(hr); t.append(thead);
      const tb = el('tbody');
      r.items.forEach((d) => {
        const tr = el('tr', 'doc-row' + (d.deletedAt ? ' doc-deleted' : ''));
        cols.forEach((c) => tr.append(el('td', c === '_id' ? 'mono small' : 'small', shortVal(d[c]))));
        const full = el('tr', 'doc-full'); full.hidden = true;
        const fullTd = el('td'); fullTd.colSpan = cols.length;
        const pre = el('pre', 'cx-code', JSON.stringify(d, null, 2));
        fullTd.append(pre); full.append(fullTd);
        tr.addEventListener('click', () => { full.hidden = !full.hidden; });
        tb.append(tr, full);
      });
      t.append(tb);
      wrap.replaceChildren(t);
    }

    bar.addEventListener('submit', (e) => { e.preventDefault(); st.q = q.value.trim(); st.deleted = del.value; st.page = 1; load(); });
    prev.addEventListener('click', () => { st.page = Math.max(1, st.page - 1); load(); });
    next.addEventListener('click', () => { st.page += 1; load(); });
    load();
  }

  /**
   * Удаление коллекции-остатка.
   * Двойная защита от опечатки: ввод имени + проверка на бэке по реестру.
   */
  async function dropCollection(c) {
    const typed = prompt(
      'ВНИМАНИЕ: коллекция будет удалена БЕЗВОЗВРАТНО, вместе с записями.\n\n' +
      `Коллекция: «${c.name}»\n` +
      `Записей:   ${c.count ? c.count.toLocaleString('ru-RU') : 0}\n\n` +
      'Чтобы подтвердить, введите имя коллекции точно (без кавычек):',
      '',
    );
    if (typed === null) return;                      // Esc — отмена
    if (typed.trim() !== c.name) {
      toast('Имя не совпало — удаление отменено.');
      return;
    }
    try {
      const r = await api('/admin/collections/' + encodeURIComponent(c.name), { method: 'DELETE' });
      toast(`Коллекция «${r.name}» удалена (записей: ${r.removedDocuments})`);
      await loadCollections(true);   // перечитывает список и сводку
    } catch (e) { toast(e.message); }
  }

  // ---- Роли (SK-8a, SK-8c): название, «права как у» у своих ролей, разделы «Рабочего места» в меню ----
  // Разделы пусто — как раньше (по старшинству роли); admin видит всё, галочек у него нет.
  // Ввод — в раскрывающейся строке (как «Таблицы»), без окна: в админке нет правой панели.
  const roleState = { sections: [], stockCats: [], zones: [] };
  const ROLE_COLS = 4;
  async function loadRoles() {
    const tbody = $('#roles-table tbody');
    const ph = el('tr'); const ptd = el('td', 'muted', 'Загрузка…'); ptd.colSpan = ROLE_COLS; ph.append(ptd);
    tbody.replaceChildren(ph);
    try {
      const [secs] = await Promise.all([
        roleState.sections.length ? { items: roleState.sections } : api('/roles/app-sections'),
        loadRoleList(true),
      ]);
      roleState.sections = secs.items || [];
      const cats = await api('/categories').catch(() => []);
      roleState.stockCats = (Array.isArray(cats) ? cats : cats.items || []).filter((c) => c.type === 'material');
      const zs = await api('/stockzones').catch(() => ({ items: [] }));
      roleState.zones = (zs.items || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
      tbody.replaceChildren();
      const list = roleList.items;
      if (!list.length) { const tr = el('tr'); const td = el('td', 'muted', 'Ролей нет'); td.colSpan = ROLE_COLS; tr.append(td); tbody.append(tr); return; }
      list.forEach((r) => tbody.append(...roleRows(r)));
    } catch (e) { tbody.replaceChildren(); toast(e.message); }
  }
  function roleRows(r) {
    const main = roleRow(r), detail = el('tr', 'col-detail');
    detail.hidden = true;
    const td = el('td', 'col-detail-cell'); td.colSpan = ROLE_COLS; detail.append(td);
    main.addEventListener('click', () => toggleRole(r, main, detail));
    return [main, detail];
  }
  const secLabel = (id) => roleState.sections.find((s) => s.id === id)?.label || id;
  function roleSummary(r) {
    if (r.name === 'admin') return 'все разделы (всегда)';
    const ids = (r.appSections || []).filter((id) => roleState.sections.some((s) => s.id === id));
    return ids.length ? ids.map(secLabel).join(', ') : 'как раньше — по старшинству роли';
  }
  function roleRow(r) {
    const tr = el('tr', 'col-row');
    tr.append(el('td', 'col-caret', '▸'));
    const name = el('td'); name.append(el('span', 'col-name', roleTitle(r)));
    tr.append(name);
    const own = !isBuiltinRole(r.name) && r.baseRole;
    tr.append(el('td', own ? '' : 'muted', own ? cap(ROLE_RU[r.baseRole] || r.baseRole) : 'встроенная'));
    const sum = el('td', 'col-doc', roleSummary(r));
    if (!(r.appSections || []).length || r.name === 'admin') sum.classList.add('muted');
    tr.append(sum);
    return tr;
  }
  // Группы галочек: порядок по смыслу. Раздел, которого нет в списке сервера, пропускается; не попавший в группы — в «Прочее».
  const ROLE_GROUPS = [
    ['Работа', ['home', 'salesorders', 'design', 'work']],
    ['Склад', ['stock', 'stock-mobile']],
    ['Снабжение', ['requests', 'suppliercatalog', 'orders']],
    ['Продукция и документы', ['products', 'offers', 'docs', 'passports']],
    ['Деньги', ['money', 'payroll']],
    ['Люди', ['partners']],
  ];
  // Зависимости (по sectionOpen в common/app-sections.ts: «Склад (телефон)» сам открывает stock и requests).
  // Ранг «Прав как у»: user < manager < accountant < director. Нарушение — оранжевая плашка у раздела.
  const BASE_RANK = { user: 0, manager: 1, accountant: 2, director: 3, admin: 4 };
  const ROLE_RULES = [
    { sec: 'stock-mobile', kind: 'zone', text: 'отметьте хотя бы один склад' },
    { sec: 'stock', kind: 'base', min: 'manager', soft: true, text: 'Только просмотр. Чтобы принимать и выдавать — права как у менеджера' },
    { sec: 'orders', kind: 'money', text: 'галочка «Деньги»' },
    { sec: 'money', kind: 'money', text: 'галочка «Деньги»' },
    { sec: 'payroll', kind: 'money', text: 'галочка «Деньги»' },
    { sec: 'payroll', kind: 'base', min: 'accountant', text: 'права не ниже бухгалтера: у менеджера ФОТ закрыт' },
    { sec: 'passports', kind: 'sec', need: 'products', text: 'раздел «Продукция»' },
  ];
  // Минимальные наборы: одним нажатием ставят самый маленький рабочий комплект.
  const ROLE_PRESETS = [
    { name: 'Кладовщик на телефоне', sections: ['stock-mobile'], zone: true, base: 'manager' },
    { name: 'Кладовщик плит (телефон)', sections: ['stock-mobile'], zone: true, zoneRe: /плит/i, base: 'manager' },
    { name: 'Кладовщик', sections: ['home', 'stock', 'requests'], zone: true, base: 'manager' },
    { name: 'Менеджер', sections: ['home', 'requests', 'suppliercatalog', 'stock', 'salesorders', 'partners', 'products', 'docs', 'work'], base: 'manager' },
    { name: 'Проектировщик', sections: ['home', 'design', 'salesorders', 'products', 'docs'], base: 'manager' },
    { name: 'Бухгалтер', sections: ['home', 'orders', 'money', 'payroll', 'salesorders', 'partners'], base: 'accountant', money: true },
  ];
  const checkedOf = (box) => (box ? [...box.querySelectorAll('input:checked')].map((c) => c.value) : []);
  function checkGrid(items, onSet) {
    const grid = el('div', 'sec-checks'); const byId = {};
    items.forEach((s) => {
      const cell = el('div', 'rl-cell'); const lb = el('label'); const cb = el('input'); cb.type = 'checkbox'; cb.value = s.id; cb.checked = onSet.has(s.id);
      lb.append(cb, el('span', '', s.label)); cell.append(lb); grid.append(cell); byId[s.id] = cell;
    });
    return { grid, byId };
  }
  const roleCard = (title, ...kids) => { const c = el('div', 'rl-card'); c.append(el('h4', '', title), ...kids); return c; };

  /** Поля роли: название (у всех), «права как у» (у своей и новой), галочки разделов (кроме admin). */
  function roleForm(r, isNew) {
    const own = isNew || (!isBuiltinRole(r.name) && !!r.baseRole);
    const wrap = el('div');
    const fields = el('div', 'role-fields');
    const lName = el('label', '', 'Название');
    const name = el('input'); name.maxLength = 128; name.placeholder = 'Например, Кладовщик'; name.value = isNew ? '' : roleTitle(r);
    lName.append(name); fields.append(lName);
    let base = null;
    if (own) {
      const lBase = el('label', '', 'Права как у');
      base = el('select');
      BASE_ROLES.forEach((n) => base.append(new Option(ROLE_HINT[n], n)));
      base.value = r.baseRole || 'manager';
      lBase.append(base); fields.append(lBase);
    }
    wrap.append(fields);
    const { lMoney, moneyHint, money, cartLabel, cartHint, resetCart, syncCart, cartChoice } = window.mountRoleOperations(r, { el, base, own, roleList });
    let box = null, stockBox = null, zoneBox = null;
    const api = { wrap, name, base, box, stockBox, zoneBox, own, money, cartChoice, isNew, warnings: () => [] };
    if (r.name === 'admin') { wrap.append(lMoney, moneyHint, roleCard('Снабжение', cartLabel, cartHint, resetCart)); return api; }

    const known = roleState.sections;
    const used = new Set(ROLE_GROUPS.flatMap((g) => g[1]));
    const groups = ROLE_GROUPS.map(([t, ids]) => [t, ids.map((id) => known.find((s) => s.id === id)).filter(Boolean)]);
    const rest = known.filter((s) => !used.has(s.id));
    if (rest.length) groups.push(['Прочее', rest]);
    const on = new Set(r.appSections || []);
    const cells = {}; const cards = el('div', 'rl-cards');
    groups.forEach(([title, items]) => {
      if (!items.length) return;
      const g = checkGrid(items, on); g.grid.classList.add("rl-secs"); Object.assign(cells, g.byId);
      const kids = [g.grid];
      if (title === 'Деньги') kids.unshift(lMoney, moneyHint);
      if (title === 'Снабжение') kids.push(cartLabel, cartHint, resetCart);
      if (title === 'Склад') kids.push(...(api.stockViewSettings = window.DataCoreRoleStockViews.mount(r, { el, checkGrid })).nodes);
      if (title === 'Склад' && roleState.zones.length) {
        kids.push(el('p', 'muted small', 'Склады: какие склады роль видит и меняет. Пусто — весь склад.'));
        const zg = checkGrid(roleState.zones.map((z) => ({ id: z.id, label: z.name })), new Set(r.warehouseIds || []));
        zoneBox = zg.grid; kids.push(zoneBox);
      }
      cards.append(roleCard(title, ...kids));
    });
    box = { querySelectorAll: (s) => cards.querySelectorAll(".rl-secs " + s), querySelector: (s) => cards.querySelector(".rl-secs " + s) };
    api.box = box; api.zoneBox = zoneBox;

    const top = el('div', 'rl-top');
    top.append(el('p', 'muted small', 'Минимальный набор — нажмите, чтобы поставить самый маленький рабочий комплект; потом можно доправить вручную.'));
    const presetRow = el('div', 'rl-presets'); const pBtns = [];
    const status = el('div', 'rl-status');
    top.append(presetRow, status);
    wrap.append(top, el('p', 'muted small', 'Отметьте разделы, которые роль видит в меню. Ничего не отмечено — как раньше, по старшинству («права как у»).'), cards);

    const curBase = () => (base ? base.value : (r.baseRole || r.name));
    const rank = (b) => BASE_RANK[b] ?? 0;
    function problems() {
      const secs = new Set(checkedOf(box)); const out = [];
      ROLE_RULES.forEach((q) => {
        if (!secs.has(q.sec)) return;
        if (q.kind === 'zone' && !checkedOf(zoneBox).length) out.push({ q, fix: zoneBox && roleState.zones.length ? () => { const z = pickZone(); if (z) z.checked = true; } : null });
        if (q.kind === 'base' && rank(curBase()) < rank(q.min)) out.push({ q, soft: q.soft, fix: base ? () => { base.value = q.min; } : null });
        if (q.kind === 'money' && !money.checked && !money.disabled) out.push({ q, fix: () => { money.checked = true; } });
        if (q.kind === 'sec' && !secs.has(q.need)) out.push({ q, fix: () => { const c = box.querySelector(`input[value="${q.need}"]`); if (c) c.checked = true; } });
      });
      return out;
    }
    const pickZone = (re) => {
      const all = [...zoneBox.querySelectorAll('input')];
      const label = (c) => c.nextSibling?.textContent || '';
      if (re) { const hit = all.find((c) => re.test(label(c))); if (hit) return hit; }
      return all.find((c) => /основн/i.test(label(c))) || all[0];
    };
    function refresh() {
      syncCart();
      Object.values(cells).forEach((c) => c.querySelector('.rl-need')?.remove());
      const all = problems(), ps = all.filter((p) => !p.soft);
      all.filter((p) => p.soft).forEach((p) => {
        const n = el('div', 'rl-need rl-hint'); n.append(el('span', '', p.q.text));
        if (p.fix) { const b = el('button', 'btn btn-sm', 'Поставить'); b.type = 'button'; b.onclick = () => { p.fix(); refresh(); }; n.append(b); }
        cells[p.q.sec]?.append(n);
      });
      const bySec = {};
      ps.forEach((p) => { (bySec[p.q.sec] ||= []).push(p); });
      Object.entries(bySec).forEach(([sec, list]) => {
        const n = el('div', 'rl-need'); n.append(el('span', '', 'Нужно ещё: ' + list.map((p) => p.q.text).join('; ')));
        const fixable = list.filter((p) => p.fix);
        if (fixable.length) { const b = el('button', 'btn btn-sm', 'Добавить'); b.type = 'button'; b.onclick = () => { fixable.forEach((p) => p.fix()); refresh(); }; n.append(b); }
        cells[sec]?.append(n);
      });
      const picked = checkedOf(box).length;
      status.className = 'rl-status ' + (!picked ? '' : ps.length ? 'warn' : 'ok');
      status.textContent = !picked ? 'Разделы не отмечены — роль работает как раньше, по старшинству.' : ps.length ? `Не хватает: ${ps.length} — смотрите оранжевые отметки у разделов.` : '✓ Роль заработает: всё нужное отмечено.';
      api.warnings = () => ps.map((p) => `«${secLabel(p.q.sec)}»: нужно ${p.q.text}`);
    }
    function apply(p, btn) {
      box.querySelectorAll('input').forEach((c) => { c.checked = p.sections.includes(c.value); });
      if (zoneBox) { zoneBox.querySelectorAll('input').forEach((c) => { c.checked = false; }); if (p.zone) { const z = pickZone(p.zoneRe); if (z) z.checked = true; } }
      if (base && p.base) base.value = p.base;
      if (p.money && !money.disabled) money.checked = true;
      pBtns.forEach((b) => b.classList.toggle('active', b === btn));
      refresh();
    }
    ROLE_PRESETS.forEach((p) => {
      const b = el('button', 'btn btn-sm', p.name); b.type = 'button'; b.onclick = () => apply(p, b);
      pBtns.push(b); presetRow.append(b);
    });
    cards.addEventListener('change', () => { pBtns.forEach((b) => b.classList.remove('active')); refresh(); });
    money.addEventListener('change', refresh); base?.addEventListener('change', refresh);

    if (roleState.stockCats.length && (r.stockCategoryIds || []).length) {
      const det = el('details', 'rl-more'); det.append(el('summary', '', 'Дополнительно'));
      det.append(el('p', 'muted small', 'Склад по категориям (старый способ): категории, которые роль видит и меняет. Ничего не отмечено — весь склад. Если выбраны склады — это поле не действует.'));
      const sg = checkGrid(roleState.stockCats, new Set(r.stockCategoryIds || []));
      stockBox = sg.grid; det.append(stockBox); wrap.append(det); api.stockBox = stockBox;
    }
    api.refresh = refresh; refresh();
    return api;
  }

  function roleBody(f) {
    const body = { label: f.name.value.trim() };
    if (f.box) body.appSections = [...f.box.querySelectorAll('input:checked')].map((c) => c.value);
    if (f.zoneBox) body.warehouseIds = [...f.zoneBox.querySelectorAll('input:checked')].map((c) => c.value);
    if (f.stockBox && !(body.warehouseIds && body.warehouseIds.length)) body.stockCategoryIds = [...f.stockBox.querySelectorAll('input:checked')].map((c) => c.value);
    Object.assign(body, window.DataCoreRoleStockViews.read(f.stockViewSettings, { isNew: f.isNew, checkedOf }));
    if (f.base) body.baseRole = f.base.value;
    const cart = f.cartChoice();
    if (cart !== undefined) body.requestCartCreate = cart;
    if (!f.money.disabled) body.money = f.money.checked;
    return body;
  }
  function toggleRole(r, main, detail) {
    const caret = main.querySelector('.col-caret');
    if (!detail.hidden) { detail.hidden = true; main.classList.remove('open'); caret.textContent = '▸'; return; }
    main.classList.add('open'); caret.textContent = '▾'; detail.hidden = false;
    const td = detail.querySelector('.col-detail-cell');
    const f = roleForm(r, false);
    const acts = el('div', 'sec-acts');
    const save = el('button', 'btn btn-primary', 'Сохранить'); save.type = 'button';
    acts.append(save);
    if (f.box) {
      const clear = el('button', 'btn', 'Снять все'); clear.type = 'button';
      clear.onclick = () => { f.box.querySelectorAll('input').forEach((c) => { c.checked = false; }); f.refresh?.(); };
      acts.append(clear);
    }
    if (f.own) {
      const del = el('button', 'btn btn-danger push', 'Удалить роль'); del.type = 'button';
      del.onclick = () => deleteRole(r, del);
      acts.append(del);
    }
    save.onclick = async () => {
      const body = roleBody(f);
      if (body.label.length < 2) { toast('Введите название роли — не короче 2 букв'); f.name.focus(); return; }
      if (!f.own) delete body.baseRole;
      const warns = f.warnings();
      if (warns.length && !confirm('Роль пока не заработает полностью:\n— ' + warns.join('\n— ') + '\n\nСохранить всё равно?')) return;
      save.disabled = true; save.textContent = 'Сохранение…';
      try {
        const upd = await api('/roles/' + encodeURIComponent(r.id || r._id), { method: 'PATCH', body: JSON.stringify(body) });
        Object.assign(r, upd || body);
        loadRoles();
        toast(`Сохранено: ${roleTitle(r)}` + (body.appSections ? ` — разделов в меню: ${body.appSections.length || 'как раньше'}` : ''));
      } catch (e) { toast('Не сохранилось: ' + e.message); save.disabled = false; save.textContent = 'Сохранить'; }
    };
    td.replaceChildren(f.wrap, acts);
    f.name.focus();
  }
  /** «+ Новая роль»: строка-форма сверху таблицы; код роли задаёт сервер. */
  function newRole() {
    const tbody = $('#roles-table tbody');
    const open = tbody.querySelector('tr.role-new');
    if (open) { open.querySelector('input')?.focus(); return; }
    const tr = el('tr', 'col-detail role-new');
    const td = el('td', 'col-detail-cell'); td.colSpan = ROLE_COLS; tr.append(td);
    const f = roleForm({ name: '', appSections: [], baseRole: 'manager' }, true);
    const acts = el('div', 'sec-acts');
    const save = el('button', 'btn btn-primary', 'Создать роль'); save.type = 'button';
    const cancel = el('button', 'btn', 'Отмена'); cancel.type = 'button';
    cancel.onclick = () => tr.remove();
    save.onclick = async () => {
      const body = roleBody(f);
      if (body.label.length < 2) { toast('Введите название роли — не короче 2 букв'); f.name.focus(); return; }
      const warns = f.warnings();
      if (warns.length && !confirm('Роль пока не заработает полностью:\n— ' + warns.join('\n— ') + '\n\nСохранить всё равно?')) return;
      save.disabled = true; save.textContent = 'Создание…';
      try {
        await api('/roles', { method: 'POST', body: JSON.stringify(body) });
        toast(`Роль «${body.label}» создана — теперь её можно выбрать у сотрудника`);
        tr.remove(); loadRoles();
      } catch (e) { toast('Не создалась: ' + e.message); save.disabled = false; save.textContent = 'Создать роль'; }
    };
    acts.append(save, cancel);
    td.append(el('h3', '', 'Новая роль'), f.wrap, acts);
    tbody.prepend(tr);
    f.name.focus();
  }
  async function deleteRole(r, btn) {
    if (!confirm(`Удалить роль «${roleTitle(r)}»? Если она назначена сотрудникам — сначала смените им роль.`)) return;
    btn.disabled = true; btn.textContent = 'Удаление…';
    try {
      await api('/roles/' + encodeURIComponent(r.id || r._id), { method: 'DELETE' });
      toast(`Роль «${roleTitle(r)}» удалена`);
      loadRoles();
    } catch (e) { toast('Не удалилась: ' + e.message); btn.disabled = false; btn.textContent = 'Удалить роль'; }
  }
  $('#role-create-btn')?.addEventListener('click', newRole);

  let toastTimer;
  function toast(msg) {
    let t = $('#toast');
    if (!t) { t = el('div'); t.id = 'toast'; document.body.append(t); }
    t.textContent = msg; t.className = 'show';
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, 3500);
  }

  // ---- A3: журнал изменений (/api/audit-logs) ----
  const ACTION_RU = {
    create: 'создание', update: 'изменение', delete: 'удаление', archive: 'в архив', restore: 'восстановление', duplicate: 'копия',
    'drop-collection': 'удаление таблицы', 'add-composition-line': 'состав: добавлена строка', 'update-composition-line': 'состав: изменена строка',
    'remove-composition-line': 'состав: удалена строка', 'admin.user.created': 'создан пользователь', 'admin.user.updated': 'изменён пользователь',
    'admin.user.deleted': 'удалён пользователь', 'admin.user.password_reset': 'сброс пароля', 'admin.user.activated': 'пользователь включён',
    'admin.user.deactivated': 'пользователь отключён', 'admin.user.password-changed': 'смена пароля', login: 'вход', logout: 'выход',
    'admin.role.created': 'создана роль', 'admin.role.updated': 'изменена роль', 'admin.role.deleted': 'удалена роль',
    'admin.permissions.catalog': 'просмотр каталога прав', set_attribute: 'атрибут задан', delete_attribute: 'атрибут удалён',
    reorder: 'порядок изменён', replace: 'замена', put_asset: 'файл загружен', remove_asset: 'файл удалён', clear: 'очистка', clear_all: 'очистка всего',
  };
  const actionRu = (a) => ACTION_RU[a] || a;
  const auditState = { page: 1, limit: 50, facetsLoaded: false };

  async function loadAuditFacets() {
    if (auditState.facetsLoaded) return;
    try {
      const f = await api('/audit-logs/facets');
      const fill = (sel, items, val, label) => items.forEach((it) => { const o = el('option', '', label(it)); o.value = val(it); sel.append(o); });
      fill($('#audit-entity'), f.entityTypes, (x) => x, (x) => x);
      fill($('#audit-action'), f.actions, (x) => x, (x) => actionRu(x) + (ACTION_RU[x] ? ' (' + x + ')' : ''));
      fill($('#audit-user'), f.users, (u) => u.userId, (u) => u.userName);
      auditState.facetsLoaded = true;
    } catch (e) { toast(e.message); }
  }

  async function loadAudit() {
    loadAuditFacets();
    const tbody = $('#audit-table tbody');
    tbody.replaceChildren(el('tr', '', ''));
    tbody.firstChild.append(el('td', 'muted', 'Загрузка…'));
    const qs = new URLSearchParams({ page: auditState.page, limit: auditState.limit });
    const add = (k, v) => { if (v) qs.set(k, v); };
    add('entityType', $('#audit-entity').value); add('action', $('#audit-action').value); add('userId', $('#audit-user').value);
    add('from', $('#audit-from').value); add('to', $('#audit-to').value);
    if (auditState.entityId) qs.set('entityId', auditState.entityId);
    let r;
    try { r = await api('/audit-logs?' + qs); } catch (e) { tbody.replaceChildren(); toast(e.message); return; }
    const pages = Math.max(1, Math.ceil(r.total / r.limit));
    $('#audit-summary').textContent = 'записей: ' + r.total.toLocaleString('ru-RU') + (auditState.entityId ? ' · только запись ' + auditState.entityId : '');
    $('#audit-page').textContent = ' стр. ' + r.page + ' / ' + pages + ' ';
    $('#audit-prev').disabled = r.page <= 1; $('#audit-next').disabled = r.page >= pages;
    tbody.replaceChildren();
    if (!r.items.length) { const tr = el('tr'); const td = el('td', 'muted', 'Записей нет'); td.colSpan = 6; tr.append(td); tbody.append(tr); return; }
    r.items.forEach((it) => {
      const tr = el('tr', 'doc-row');
      tr.append(
        el('td', 'small', it.createdAt ? new Date(it.createdAt).toLocaleString('ru-RU') : '—'),
        el('td', '', it.actorName || it.userName || '—'),
        (() => { const td = el('td', '', it.actionRu || actionRu(it.action)); td.title = it.action || ''; return td; })(),
        el('td', '', it.entityType || '—'),
      );
      const idTd = el('td', 'mono small');
      if (it.entityId) {
        const a = el('a', 'link', it.entityId.slice(-8)); a.href = '#'; a.title = 'Показать всю историю этой записи: ' + it.entityId;
        a.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); auditState.entityId = it.entityId; auditState.page = 1; loadAudit(); });
        idTd.append(a);
      } else idTd.textContent = '—';
      tr.append(idTd, el('td', 'small muted', it.ipAddress || ''));
      const full = el('tr', 'doc-full'); full.hidden = true;
      const td = el('td'); td.colSpan = 6;
      td.append(el('pre', 'cx-code', JSON.stringify(it.details ?? {}, null, 2)));
      full.append(td);
      tr.addEventListener('click', () => { full.hidden = !full.hidden; });
      tbody.append(tr, full);
    });
  }

  // ---- Подключение: адрес, ключ, промт для ИИ, примеры, схема (/api/meta/*) ----
  const BASE_URL = location.origin + API;
  const META_HIDE = new Set(['users', 'roles', 'permissions', 'featureflags', 'rate_limit_entries', 'desktop_pairing_keys', 'supplyintakereviews',
    'browserdevicegrants', 'deviceinvites', 'auditlogs', 'idempotency_records', 'counters', 'dictionary_labels', 'migration_flags', 'stock_catalog_name_reservations', 'supplyinvoicepayments']);
  const cxState = { schema: null, lang: 'sheets' };
  function fieldLabel(f) {
    let s = f.path + (f.required ? '*' : '');
    if (f.ref) s += '→' + f.ref;
    if (f.enum) s += ' [' + f.enum.slice(0, 6).join('|') + (f.enum.length > 6 ? '|…' : '') + ']';
    return s;
  }
  const buildPrompt = () => CP.buildManagerFile(promptMeta(lastIssuedKey));

  function codeSample(lang, app, coll) {
    const path = `/apps/${app}/${coll}`;
    if (lang === 'sheets') {
      return `// Google Таблица → Расширения → Apps Script. Ключ: Настройки проекта → Свойства скрипта → DATACORE_KEY
const BASE = '${BASE_URL}';
const KEY = PropertiesService.getScriptProperties().getProperty('DATACORE_KEY');
const PATH = '${path}';

function api(method, path, body) {
  const r = UrlFetchApp.fetch(BASE + path, {
    method: method, contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + KEY },
    payload: body ? JSON.stringify(body) : undefined,
  });
  if (r.getResponseCode() >= 300) throw new Error(r.getResponseCode() + ': ' + r.getContentText());
  return r.getContentText() ? JSON.parse(r.getContentText()) : null;
}

// Загрузить данные из базы на лист «${coll}» (первая строка — заголовки)
function pull() {
  const res = api('get', PATH + '?limit=200&sort=-createdAt');
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName('${coll}') || ss.insertSheet('${coll}');
  const keys = ['id', ...new Set(res.items.flatMap(o => Object.keys(o)).filter(k => !['id', '_id'].includes(k)))];
  sh.clear();
  sh.getRange(1, 1, 1, keys.length).setValues([keys]);
  if (res.items.length) sh.getRange(2, 1, res.items.length, keys.length).setValues(
    res.items.map(o => keys.map(k => o[k] == null ? '' : typeof o[k] === 'object' ? JSON.stringify(o[k]) : o[k])));
}

// Отправить строки листа в базу: пустой id — создать, есть id — обновить
function push() {
  const sh = SpreadsheetApp.getActive().getSheetByName('${coll}');
  const [head, ...rows] = sh.getDataRange().getValues();
  const skip = ['id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'deletedAt'];
  rows.forEach(r => {
    const o = {}; head.forEach((h, i) => { if (h && !skip.includes(h) && r[i] !== '') o[h] = r[i]; });
    const id = r[head.indexOf('id')];
    if (id) api('patch', PATH + '/' + id, o); else api('post', PATH, o);
  });
  pull();
}`;
    }
    if (lang === 'python') {
      return `import requests

BASE = "${BASE_URL}"
H = {"Authorization": "Bearer kppd_..."}   # ключ лучше брать из переменной окружения

# создать (можно списком — до 500 шт.)
r = requests.post(f"{BASE}${path}", json={"customer": "Иван", "total": 1500}, headers=H, timeout=10)
r.raise_for_status(); item = r.json(); print(item["id"])

# список с фильтром и сортировкой
import json
q = {"filter": json.dumps({"total": {"$gte": 1000}}), "sort": "-createdAt", "limit": 50}
print(requests.get(f"{BASE}${path}", params=q, headers=H, timeout=10).json()["items"])

# изменить и удалить
requests.patch(f"{BASE}${path}/{item['id']}", json={"status": "paid"}, headers=H, timeout=10)
requests.delete(f"{BASE}${path}/{item['id']}", headers=H, timeout=10)`;
    }
    if (lang === 'js') {
      return `const BASE = '${BASE_URL}';
const KEY = process.env.DATACORE_KEY;   // kppd_...
const api = async (method, path, body) => {
  const r = await fetch(BASE + path, { method, headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(r.status + ': ' + await r.text());
  return r.status === 204 ? null : r.json();
};

const item = await api('POST', '${path}', { customer: 'Иван', total: 1500 });
const list = await api('GET', '${path}?limit=50&sort=-createdAt&filter=' + encodeURIComponent(JSON.stringify({ total: { $gte: 1000 } })));
await api('PATCH', '${path}/' + item.id, { status: 'paid' });
await api('DELETE', '${path}/' + item.id);`;
    }
    return `KEY=kppd_...
curl -s -X POST "${BASE_URL}${path}" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{"customer":"Иван","total":1500}'
curl -s "${BASE_URL}${path}?limit=50&sort=-createdAt" -H "Authorization: Bearer $KEY"
curl -s "${BASE_URL}/meta/schema" -H "Authorization: Bearer $KEY"`;
  }

  const LANG_NOTE = {
    sheets: 'Вставьте в Apps Script, сохраните ключ в «Свойствах скрипта» под именем DATACORE_KEY, запустите pull() — данные появятся на листе. Правьте строки и запускайте push().',
    python: 'Нужна библиотека requests (pip install requests).',
    js: 'Node.js 18+ или браузер (в браузере не храните ключ в открытом коде страницы).',
    curl: 'Для быстрой проверки из терминала.',
  };

  function renderCode() {
    const app = ($('#cx-app').value.trim().toLowerCase() || 'shop').replace(/[^a-z0-9]/g, '');
    const coll = ($('#cx-coll').value.trim().toLowerCase() || 'items').replace(/[^a-z0-9_]/g, '');
    $('#cx-code').textContent = codeSample(cxState.lang, app, coll);
    $('#cx-lang-note').textContent = LANG_NOTE[cxState.lang];
  }

  function renderSchema(schema) {
    const box = $('#cx-schema');
    box.replaceChildren();
    schema.collections.filter((c) => !META_HIDE.has(c.collection)).forEach((c) => {
      const d = el('details', 'cx-coll');
      const sum = el('summary');
      sum.append(el('b', 'mono', c.collection), el('span', 'muted small', ' ' + (c.description || '') + ' · полей: ' + c.fields.length));
      d.append(sum);
      const ul = el('ul', 'cx-fields');
      const add = (fields, prefix) => fields.forEach((f) => {
        const li = el('li', 'mono small', prefix + fieldLabel(f) + ' : ' + (f.itemType ? f.type + '<' + f.itemType + '>' : f.type));
        ul.append(li);
        if (f.fields) add(f.fields, prefix + f.path + '.');
      });
      add(c.fields, '');
      d.append(ul);
      box.append(d);
    });
  }

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function fetchText(path) {
    const res = await authFetch(path);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }

  // ---- Сервер: место на диске (TASKS ДИ.2) ----
  // меньше гигабайта — в мегабайтах (иначе «0 ГБ» у небольшой базы)
  const gb = (b) => (b == null ? '—' : b < 1024 ** 3 ? Math.max(b ? 0.1 : 0, Math.round((b / 1024 ** 2) * 10) / 10).toLocaleString('ru-RU') + ' МБ' : (Math.round((b / 1024 ** 3) * 10) / 10).toLocaleString('ru-RU') + ' ГБ');
  async function loadServer() {
    const box = $('#server-box');
    try {
      const d = await api('/health/disk');
      const bar = el('div', 'srv-bar ' + d.level); const fill = el('i'); fill.style.width = Math.min(100, d.usedPct) + '%'; bar.append(fill);
      const head = el('div', 'srv-head');
      head.append(el('b', 'srv-big', `Занято ${gb(d.usedBytes)} из ${gb(d.totalBytes)}`), el('span', 'srv-pct ' + d.level, `${String(d.usedPct).replace('.', ',')}% · свободно ${gb(d.freeBytes)}`));
      const forecast = d.daysLeft != null ? `При росте ${gb(d.growthPerDay)} в день места хватит примерно на ${d.daysLeft} дн.`
        : d.growthPerDay != null ? 'За последние дни занятое место не растёт.' : 'Прогноз появится, когда накопится история (от 3 дней — снимок пишется при каждом открытии этой вкладки).';
      const rows = [['База (Mongo)', gb(d.parts.mongoBytes)], ['Фото и файлы', `${gb(d.parts.uploadsBytes)} · ${d.parts.uploadsFiles} файлов`], ...(d.parts.attachmentsBytes != null ? [['Вложения', `${gb(d.parts.attachmentsBytes)} · ${d.parts.attachmentsFiles ?? 0} файлов`]] : []), ['Бэкапы', d.parts.backupsBytes == null ? 'не видно (том данных не подключён)' : `${gb(d.parts.backupsBytes)} · копий базы: ${d.parts.backupCount}`], ['Что измеряется', d.volume]];
      const dl = el('dl', 'srv-parts'); rows.forEach(([k, v]) => dl.append(el('dt', null, k), el('dd', null, v)));
      const aw = d.attachmentsWarning; const awNote = aw && aw.text ? el('p', 'srv-pct ' + (aw.level === 'danger' ? 'danger' : 'warn'), aw.text) : null;
      box.replaceChildren(head, bar, el('p', 'panel-note', forecast), dl, ...(awNote ? [awNote] : []), el('p', 'muted', 'Проверено: ' + new Date(d.checkedAt).toLocaleString('ru-RU')));
    } catch (e) { box.replaceChildren(el('p', 'error', 'Не удалось узнать место на диске: ' + e.message)); }
  }
  // ---- Сервер: подозрительные запросы, входы и действия ----
  function simpleTable(head, rows) {
    const wrap = el('div', 'table-wrap'), t = el('table', 'table'), tr = el('tr');
    head.forEach((h) => tr.append(el('th', null, h)));
    t.append(el('thead')); t.firstChild.append(tr);
    const tb = el('tbody');
    rows.forEach((r) => { const x = el('tr'); r.forEach((c) => x.append(el('td', null, String(c ?? '—')))); tb.append(x); });
    t.append(tb); wrap.append(t); return wrap;
  }
  const fmtDt = (v) => (v ? new Date(v).toLocaleString('ru-RU') : '—');
  async function loadSecurity(days = 1) {
    const box = $('#security-box');
    try {
      const d = await api('/health/security?days=' + days);
      const sw = el('div', 'srv-btns');
      [[1, 'Сутки'], [7, 'Неделя']].forEach(([n, t]) => { const b = el('button', 'btn' + (n === days ? ' btn-primary' : ''), t); b.type = 'button'; b.addEventListener('click', () => { b.disabled = true; loadSecurity(n); }); sw.append(b); });
      const body = d.items.length
        ? simpleTable(['Адрес', 'Всего отказов', 'Нет входа (401)', 'Запрещено (403)', 'Не найдено (404)', 'Неудачных входов'], d.items.map((i) => [i.ip, i.total, i.c401, i.c403, i.c404, i.loginFail]))
        : el('p', 'muted', 'Подозрительных запросов нет');
      box.replaceChildren(sw, body);
    } catch (e) { box.replaceChildren(el('p', 'error', 'Не удалось загрузить: ' + e.message)); }
  }
  async function loadVisits() {
    const box = $('#visits-box');
    try {
      const d = await api('/health/visits?days=7');
      const a = el('h4', null, 'Последний вход'), b = el('h4', null, 'Действия за 7 дней (только записи)');
      const logins = d.logins.length ? simpleTable(['Пользователь', 'Роль', 'Последний вход'], d.logins.map((u) => [u.name ? `${u.name} (${u.username})` : u.username, u.role, fmtDt(u.lastLoginAt)])) : el('p', 'muted', 'Входов нет');
      const acts = d.activity.length ? simpleTable(['Пользователь', 'Действий', 'Последнее', 'Разделы'], d.activity.map((u) => [u.user, u.actions, fmtDt(u.lastAt), (u.sections || []).join(', ')])) : el('p', 'muted', 'Действий нет');
      box.replaceChildren(a, logins, b, acts);
    } catch (e) { box.replaceChildren(el('p', 'error', 'Не удалось загрузить: ' + e.message)); }
  }
  // ---- Сервер: резервные копии (список + скачивание ZIP) ----
  const PART_RU = { all: 'Всё', mongo: 'База', uploads: 'Фото' };
  async function saveBackup(stamp, part, prog, single) {
    const name = single ? `srv-erp-${stamp.replace(/[-_]/g, '').replace(/^(\d{8})(\d{4})\d{2}$/, '$1-$2')}.tgz` : `datacore-backup-${stamp}${part === 'all' ? '' : '-' + part}.zip`;
    const mb = (n) => (n / 1024 ** 2).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МБ';
    let file = null;
    try {
      // окно выбора папки открываем сразу по клику — иначе браузер его не разрешит
      if (window.showSaveFilePicker) file = await window.showSaveFilePicker({ suggestedName: name, startIn: 'documents', types: single ? [{ description: 'Архив', accept: { 'application/gzip': ['.tgz'] } }] : [{ description: 'ZIP-архив', accept: { 'application/zip': ['.zip'] } }] });
    } catch (e) { if (e.name === 'AbortError') { toast('Скачивание отменено'); return; } file = null; }
    let w = null;
    try {
      prog.textContent = 'Готовим архив…';
      const res = await authFetch(`/health/backups/${stamp}/download?part=${part}`);
      if (!res.ok) { let m = 'Не удалось скачать копию'; try { m = (await res.json()).message || m; } catch { /* не JSON */ } throw new Error(m); }
      let got = 0;
      if (file) {
        w = await file.createWritable();
        const rd = res.body.getReader();
        for (;;) { const { done, value } = await rd.read(); if (done) break; await w.write(value); got += value.length; prog.textContent = 'Скачано ' + mb(got); }
        await w.close(); w = null;
      } else {
        const blob = await res.blob(); got = blob.size;
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      }
      prog.textContent = ''; toast('Копия сохранена: ' + mb(got));
    } catch (e) {
      if (w) await w.abort().catch(() => {});
      prog.textContent = ''; toast('Не удалось сохранить копию: ' + (e.message || 'обрыв связи'));
    }
  }
  // ---- Сервер: копии вне дома (БКП.4) — цели WebDAV, время, пароль шифрования ----
  async function loadOffsite() {
    const box = $('#offsite-box');
    const field = (label, inp, hint) => { const l = el('label', 'srv-field'); l.append(el('span', null, label), inp); if (hint) l.append(el('small', 'muted', hint)); return l; };
    const input = (type, value, ph) => { const i = el('input'); i.type = type; i.value = value ?? ''; if (ph) i.placeholder = ph; i.autocomplete = 'off'; return i; };
    const btn = (txt, cls, fn) => { const b = el('button', 'btn' + (cls ? ' ' + cls : ''), txt); b.type = 'button'; b.addEventListener('click', async () => { b.disabled = true; try { await fn(); } catch (e) { toast(e.message); } finally { b.disabled = false; } }); return b; };
    const send = (path, method, body) => api('/health/offsite' + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let d;
    try { d = await api('/health/offsite'); } catch (e) { box.replaceChildren(el('p', 'error', 'Не удалось загрузить: ' + e.message)); return; }
    const parts = [];
    const time = input('time', d.settings.time); const keep = input('number', d.settings.keep); keep.min = 1; keep.max = 60;
    const pass = input('password', '', d.settings.hasPassword ? 'задан — впишите, чтобы сменить' : 'не задан — не короче 10 знаков');
    const set = el('div', 'srv-form');
    set.append(field('Время отправки', time, 'Каждый день. Ночная копия готова к 03:00 — ставьте позже, например 04:30.'),
      field('Хранить копий', keep, 'Старые удаляются, остаются последние N.'),
      field('Пароль шифрования', pass, 'Запишите и храните у себя. Без него копию не открыть: расшифровка — backend/scripts/backup-decrypt.js.'),
      btn('Сохранить настройки', 'btn-primary', async () => { const b = { time: time.value, keep: Number(keep.value) }; if (pass.value) b.password = pass.value; await send('/settings', 'PUT', b); toast('Настройки сохранены'); loadOffsite(); }));
    parts.push(set, el('p', 'muted', `Последняя копия на сервере: ${d.latestBackup ? new Date(d.latestBackup).toLocaleString('ru-RU') : 'нет'}${d.settings.lastAuto ? ' · последняя автоотправка: ' + d.settings.lastAuto : ''}`));
    const list = el('div', 'srv-targets');
    if (!d.targets.length) list.append(el('p', 'muted', 'Мест пока нет — добавьте ниже.'));
    d.targets.forEach((t) => {
      const row = el('div', 'srv-target');
      const st = t.last ? `${t.last.ok ? '✔' : '✖'} ${new Date(t.last.at).toLocaleString('ru-RU')} — ${t.last.message}${t.last.bytes ? ' · ' + gb(t.last.bytes) : ''}` : 'Ещё не отправляли';
      const res = el('span', 'muted');
      const smbT = t.kind === 'smb';
      row.append(el('b', null, t.name + (smbT ? ' · сетевая папка' : '') + (t.enabled ? '' : ' (выключено)')), el('div', 'muted', `${t.url} · ${t.username} · папка «${t.folder || '/'}»${smbT ? ` · хранить ${t.keep}` : ''} · пароль ${t.hasSecret ? 'задан' : 'не задан'}`), el('div', t.last && !t.last.ok ? 'error' : 'muted', st + (t.pending ? ' · ожидает сервер копий…' : '')));
      const acts = el('div', 'srv-btns');
      acts.append(
        btn('Проверить связь', '', async () => { res.textContent = 'Проверяю…'; const r = await send(`/targets/${t.id}/test`, 'POST'); res.textContent = r.message; res.className = r.ok ? 'ok' : 'error'; if (smbT) loadOffsite(); }),
        btn('Отправить сейчас', '', async () => { res.textContent = 'Отправляю — архив и выгрузка, это долго…'; const r = await send('/run', 'POST', { id: t.id }); res.textContent = r.results.map((x) => x.message).join('; '); loadOffsite(); }),
        btn(t.enabled ? 'Выключить' : 'Включить', '', async () => { await send(`/targets/${t.id}`, 'PATCH', { enabled: !t.enabled }); loadOffsite(); }),
        btn('Удалить', 'btn-danger', async () => { if (!confirm(`Удалить место «${t.name}»? Копии в нём останутся.`)) return; await send(`/targets/${t.id}`, 'DELETE'); loadOffsite(); }), res);
      row.append(acts); list.append(row);
    });
    parts.push(list);
    // Тип хранилища — подсказки и пример адреса под выбранный вид (любой сервер с WebDAV)
    const KINDS = [
      { k: 'nas', name: 'Сетевой диск (Synology, QNAP, роутер с диском)', url: 'https://192.168.1.10:5006', ex: 'https://адрес-диска:5006 — в Synology включите «WebDAV» (Панель управления → Файловые службы или пакет WebDAV Server), порт HTTPS 5006.', login: 'Пользователь диска с правом записи в папку.', pass: 'Пароль этого пользователя.' },
      { k: 'nextcloud', name: 'Nextcloud / ownCloud', url: 'https://cloud.example.ru/remote.php/dav/files/ЛОГИН', ex: 'https://ваш-адрес/remote.php/dav/files/ЛОГИН — точный адрес: Файлы → Настройки (внизу слева) → WebDAV.', login: 'Логин Nextcloud.', pass: 'Пароль приложения: Настройки → Безопасность → «Создать пароль приложения».' },
      { k: 'cloud', name: 'Облако с WebDAV (Koofr, 4shared, pCloud и др.)', url: 'https://app.koofr.net/dav/Koofr', ex: 'Адрес WebDAV берите в справке облака. Примеры: Koofr — https://app.koofr.net/dav/Koofr, 4shared — https://webdav.4shared.com.', login: 'Логин (обычно почта) облака.', pass: 'Часто нужен отдельный «пароль приложения» из настроек безопасности облака.' },
      { k: 'other', name: 'Другой сервер WebDAV', url: 'https://', ex: 'Полный адрес WebDAV, начинается с https://.', login: 'Логин сервера.', pass: 'Пароль сервера.' },
    ];
    const kind = el('select'); KINDS.forEach((x) => { const o = el('option', null, x.name); o.value = x.k; kind.append(o); });
    const n = input('text', '', 'например: Диск в офисе'); const u = input('url', '', KINDS[0].url); const lg = input('text', '', 'логин');
    const pw = input('password', '', 'пароль'); const f = input('text', 'datacore-backups');
    const uF = field('Адрес WebDAV', u, KINDS[0].ex), lgF = field('Логин', lg, KINDS[0].login), pwF = field('Пароль', pw, KINDS[0].pass);
    const hint = (fl, t) => { fl.querySelector('small').textContent = t; };
    kind.addEventListener('change', () => { const x = KINDS.find((y) => y.k === kind.value); u.placeholder = x.url; hint(uF, x.ex); hint(lgF, x.login); hint(pwF, x.pass); if (!n.value) n.placeholder = x.name; });
    const addWebdav = async () => {
      if (!/^https?:\/\/[^/]+/.test(u.value.trim())) throw new Error('Адрес должен начинаться с https:// — пример под полем');
      if (!lg.value.trim() || !pw.value) throw new Error('Впишите логин и пароль');
      await send('/targets', 'POST', { name: n.value.trim() || KINDS.find((y) => y.k === kind.value).name, url: u.value.trim(), username: lg.value.trim(), password: pw.value, folder: f.value });
      toast('Место добавлено — нажмите «Проверить связь»'); loadOffsite();
    };
    const add = el('details', 'srv-add'); add.append(el('summary', null, '+ Добавить место для копий'));
    const form = el('div', 'srv-form');
    form.append(
      el('p', 'muted', 'Подойдёт любое хранилище с WebDAV: сетевой диск, свой облачный сервер или облако. Копия уходит зашифрованной — хранилище её не прочтёт. После добавления нажмите «Проверить связь».'),
      field('Где хранить', kind), field('Название', n), uF, lgF, pwF,
      field('Папка', f, 'Создастся сама.'),
      btn('Добавить', 'btn-primary', addWebdav));
    if (d.smbEnabled) {
      // Тип места: сетевая папка (SMB) — отправляет сервер копий, результат появится в строке места через минуту
      const type = el('select'); [['webdav', 'WebDAV (по интернету)'], ['smb', 'Сетевая папка (SMB)']].forEach(([v, name]) => { const o = el('option', null, name); o.value = v; type.append(o); });
      const smbHint = el('p', 'muted', 'Сетевая папка: адрес вида //192.168.88.2/ИмяПапки (без «$»), логин и пароль пользователя диска. Копию отправляет сервер копий, результат появится в строке места в течение минуты.');
      const smbKeep = input('number', 14); smbKeep.min = 1; smbKeep.max = 60; const keepF = field('Хранить копий', smbKeep, 'Старые удаляются, остаются последние N.');
      const sync = () => {
        const smb = type.value === 'smb';
        smbHint.hidden = !smb; keepF.hidden = !smb; kind.closest('label').hidden = smb;
        hint(uF, smb ? 'Например: //192.168.88.2/ERPBak' : KINDS.find((y) => y.k === kind.value).ex); u.placeholder = smb ? '//адрес-диска/папка' : KINDS.find((y) => y.k === kind.value).url;
        uF.querySelector('span').textContent = smb ? 'Адрес сетевой папки' : 'Адрес WebDAV'; f.value = smb ? 'srv-erp' : 'datacore-backups';
      };
      type.addEventListener('change', sync);
      // отправка по SMB на этом сервере установлена? (хост отмечается раз в минуту)
      const agentOk = d.smbAgentAt && Date.now() - new Date(d.smbAgentAt).getTime() < 5 * 60000;
      const agentHint = el('p', agentOk ? 'muted' : 'warn', agentOk ? 'Отправка по SMB на этом сервере работает.' : 'На этом сервере отправка по SMB ещё не установлена: пульт → «Копии на NAS: установить». Место можно добавить сейчас — копии пойдут после установки.');
      const syncAgent = () => { agentHint.hidden = type.value !== 'smb'; };
      type.addEventListener('change', syncAgent);
      form.prepend(field('Тип', type), smbHint, agentHint, keepF); sync(); syncAgent();
      form.lastElementChild.replaceWith(btn('Добавить', 'btn-primary', async () => {
        if (type.value !== 'smb') return addWebdav();
        if (!/^\/\/[^/\s]+\/[^/\s]+$/.test(u.value.trim())) throw new Error('Адрес должен быть вида //192.168.88.2/ИмяПапки');
        if (!lg.value.trim() || !pw.value) throw new Error('Впишите логин и пароль');
        await send('/targets', 'POST', { kind: 'smb', name: n.value.trim() || 'Сетевая папка', url: u.value.trim(), username: lg.value.trim(), password: pw.value, folder: f.value, keep: Number(smbKeep.value) });
        toast('Место добавлено — нажмите «Проверить связь»'); loadOffsite();
      }));
    }
    add.append(form);
    parts.push(add);
    box.replaceChildren(...parts);
    // сетевую папку проверяет сервер копий раз в минуту — пока он не ответил, строка обновляется сама
    clearTimeout(loadOffsite.timer);
    if (d.targets.some((t) => t.pending)) loadOffsite.timer = setTimeout(() => { if (box.isConnected) loadOffsite(); }, 10000);
  }
  async function loadBackups() {
    const box = $('#backups-box');
    try {
      const d = await api('/health/backups');
      if (!d.mounted) { box.replaceChildren(el('p', 'muted', 'Папка копий не подключена к серверу — список недоступен.')); return; }
      if (!d.items.length) { box.replaceChildren(el('p', 'muted', 'Копий пока нет — они создаются ночью автоматически.')); return; }
      const prog = el('span', 'muted srv-prog');
      const table = el('table', 'srv-backups');
      const hr = el('tr'); ['Дата', 'База · объём содержимого', 'Фото · объём содержимого', 'Скачать'].forEach((h) => hr.append(el('th', null, h)));
      const th = el('thead'); th.append(hr); table.append(th);
      const tb = el('tbody');
      d.items.forEach((it) => {
        const tr = el('tr');
        const btns = el('td', 'srv-btns');
        (it.single ? ['all'] : ['all', 'mongo', 'uploads']).forEach((part) => { // single — один архив второго сервера
          const b = el('button', 'btn small', PART_RU[part]); b.type = 'button';
          if (part === 'uploads' && it.uploadsBytes == null) b.disabled = true;
          b.addEventListener('click', async () => { table.querySelectorAll('button').forEach((x) => { x.disabled = true; }); await saveBackup(it.stamp, part, prog, it.single); table.querySelectorAll('button').forEach((x) => { x.disabled = false; }); });
          btns.append(b);
        });
        tr.append(el('td', null, new Date(it.date).toLocaleString('ru-RU')), el('td', null, gb(it.mongoBytes)), el('td', null, it.single ? 'в архиве' : it.uploadsBytes == null ? 'нет' : gb(it.uploadsBytes)), btns);
        tb.append(tr);
      });
      table.append(tb);
      box.replaceChildren(table, prog, el('p', 'muted', 'Копию можно сохранить на любой диск — браузер спросит папку.'), el('p', 'muted', 'Как вернуть данные. Одну запись (заявку, заказ, позицию) — через «Корзину» в приложении: удалённое лежит там, кнопка «Вернуть». Кнопки «откатить всю базу» здесь нет нарочно: база общая с CRM, откат стёр бы всю работу после копии у всех. Полное восстановление (сбой диска, порча базы) делает администратор сервера по инструкции deploy/synology/README.md «Копии вне дома», шаги 4–5 — сначала на проверочной копии.'));
    } catch (e) { box.replaceChildren(el('p', 'error', 'Не удалось получить список копий: ' + e.message)); }
  }
  // ---- Сервер: переносной пакет для переезда (кнопка → файл-запрос → cron хоста → скачивание) ----
  let bundleTimer = null;
  let bundlePosting = false;
  async function saveBundle(name, prog) {
    const mb = (n) => (n / 1024 ** 2).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МБ';
    let file = null;
    try {
      if (window.showSaveFilePicker) file = await window.showSaveFilePicker({ suggestedName: name, startIn: 'documents', types: [{ description: 'Архив tar.gz', accept: { 'application/gzip': ['.gz'] } }] });
    } catch (e) { if (e.name === 'AbortError') { toast('Скачивание отменено'); return; } file = null; }
    let w = null;
    try {
      prog.textContent = 'Начинаем…';
      const res = await authFetch('/health/bundle/' + encodeURIComponent(name) + '/download');
      if (!res.ok) { let m = 'Не удалось скачать пакет'; try { m = (await res.json()).message || m; } catch { /* не JSON */ } throw new Error(m); }
      let got = 0;
      if (file) {
        w = await file.createWritable();
        const rd = res.body.getReader();
        for (;;) { const { done, value } = await rd.read(); if (done) break; await w.write(value); got += value.length; prog.textContent = 'Скачано ' + mb(got); }
        await w.close(); w = null;
      } else {
        const blob = await res.blob(); got = blob.size;
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      }
      prog.textContent = ''; toast('Пакет сохранён: ' + mb(got));
    } catch (e) {
      if (w) await w.abort().catch(() => {});
      prog.textContent = ''; toast('Не удалось сохранить пакет: ' + (e.message || 'обрыв связи'));
    }
  }
  async function loadBundle(since) {
    clearTimeout(bundleTimer);
    const box = $('#bundle-box');
    if (!box) return;
    try {
      const d = await api('/health/bundle');
      if (!d.mounted) { box.replaceChildren(el('p', 'muted', 'Недоступно на этом сервере.')); return; }
      const st = d.status || { state: 'idle' };
      const busy = st.state === 'queued' || st.state === 'running';
      if (st.state !== 'idle') bundlePosting = false;
      const started = since || Date.now();
      const buildDone = st.state === 'done';
      const btn = el('button', 'btn', buildDone ? 'Пересобрать' : 'Собрать пакет');
      btn.type = 'button';
      btn.disabled = busy || bundlePosting;
      btn.addEventListener('click', async () => {
        bundlePosting = true;
        btn.disabled = true;
        try { await api('/health/bundle', { method: 'POST' }); toast('Запрос отправлен — сборка начнётся в течение минуты'); } catch (e) { bundlePosting = false; toast(e.message); }
        loadBundle(Date.now());
      });
      const MSG = {
        queued: '⏳ Ждёт запуска на хосте — это займёт до минуты…',
        running: '⚙️ Собирается' + (st.startedAt ? ' с ' + new Date(st.startedAt).toLocaleTimeString('ru-RU') : '') + ' — обычно 5–10 минут, страница обновляется сама…',
        done: '✅ Пакет собран' + (st.finishedAt ? ' в ' + new Date(st.finishedAt).toLocaleTimeString('ru-RU') : '') + ' — скачайте «Новый» ниже. Нужна свежая сборка — нажмите «Пересобрать».',
        failed: 'Ошибка сборки' + (st.finishedAt ? ' (' + new Date(st.finishedAt).toLocaleString('ru-RU') + ')' : ''),
        idle: '',
      };
      const lineClass = st.state === 'failed' ? 'error' : st.state === 'done' ? 'ok' : 'muted';
      const line = el('p', lineClass, MSG[st.state] || '');
      const wrap = el('div', 'srv-btns'); wrap.append(btn);
      const parts = [wrap, line];
      if (st.state === 'failed' && st.error) parts.push(el('pre', 'mono small', st.error));
      if (st.state === 'idle' || st.state === 'done') parts.push(el('p', 'muted small', 'Хранятся последние 2 пакета; старые удаляются автоматически.'));
      if (busy) parts.push(el('p', 'muted small', 'Закрывать вкладку можно — сборка идёт на сервере.'));
      if (d.items.length) {
        const totalBytes = d.items.reduce((s, it) => s + (it.bytes || 0), 0);
        parts.push(el('p', 'muted small', 'На сервере пакетов: ' + d.items.length + ' · занято ' + gb(totalBytes) + '.'));
        const prog = el('span', 'muted srv-prog');
        const table = el('table', 'srv-backups');
        const hr = el('tr'); ['', 'Дата', 'Размер', 'Скачать'].forEach((x) => hr.append(el('th', null, x)));
        const th = el('thead'); th.append(hr); table.append(th);
        const tb = el('tbody');
        const newest = d.items.reduce((a, b) => new Date(a.date) > new Date(b.date) ? a : b, d.items[0]);
        d.items.forEach((it) => {
          const isNew = it.name === newest.name;
          const b = el('button', 'btn small', 'Скачать'); b.type = 'button';
          b.addEventListener('click', async () => { table.querySelectorAll('button').forEach((x) => { x.disabled = true; }); await saveBundle(it.name, prog); table.querySelectorAll('button').forEach((x) => { x.disabled = false; }); });
          const del = el('button', 'btn small btn-danger', 'Удалить'); del.type = 'button';
          del.addEventListener('click', async () => {
            if (!confirm(`Удалить пакет «${it.name}»? Восстановить будет нельзя.`)) return;
            del.disabled = true;
            try { await api('/health/bundle/' + encodeURIComponent(it.name), { method: 'DELETE' }); toast('Пакет удалён'); loadBundle(); } catch (e) { toast('Не удалось удалить: ' + e.message); del.disabled = false; }
          });
          const tr = el('tr'); if (isNew) tr.className = 'srv-new-row';
          const td = el('td', 'srv-btns'); td.append(b, del);
          const badge = isNew ? el('span', 'tag active', 'Новый') : el('span', null, '');
          tr.append(el('td', null), el('td', null, new Date(it.date).toLocaleString('ru-RU')), el('td', null, gb(it.bytes)), td);
          tr.firstElementChild.append(badge);
          tb.append(tr);
        });
        table.append(tb);
        parts.push(table, prog, el('p', 'muted', 'Пакет можно сохранить на любой диск — браузер спросит папку.'));
      } else if (!busy) parts.push(el('p', 'muted', 'Пакетов пока нет.'));
      box.replaceChildren(...parts);
      if (busy && !$('#tab-server').hidden) {
        if (Date.now() - started > 40 * 60 * 1000) line.textContent = 'Сборка идёт дольше обычного — обновите вкладку позже или проверьте хост.';
        else bundleTimer = setTimeout(() => loadBundle(started), 5000);
      }
    } catch (e) { box.replaceChildren(el('p', 'error', 'Не удалось получить состояние пакета: ' + e.message)); }
  }
  // Вкладка «Сервер» ничего не грузит сама: каждый блок — по кнопке, с подсказкой, сколько ждать
  function idleBox(sel, text, label, fn) {
    const box = $(sel); if (!box) return;
    const b = el('button', 'btn', label); b.type = 'button';
    b.addEventListener('click', () => { b.disabled = true; box.replaceChildren(el('p', 'muted', 'Загружаю… ' + text.wait)); fn(); });
    const wrap = el('div', 'srv-btns'); wrap.append(b);
    box.replaceChildren(el('p', 'muted', text.what), wrap);
  }
  function serverIdle() {
    idleBox('#server-box', { what: 'Сколько места занято на диске сервера.', wait: 'Обычно до 10 секунд.' }, 'Проверить место на диске', loadServer);
    idleBox('#security-box', { what: 'Кто и с какого адреса получал отказы и ошибки входа.', wait: 'Обычно пара секунд.' }, 'Показать подозрительные запросы', () => loadSecurity(1));
    idleBox('#visits-box', { what: 'Кто последним входил и что менял за неделю.', wait: 'Обычно пара секунд.' }, 'Показать входы и действия', loadVisits);
    idleBox('#backups-box', { what: 'Список ночных копий базы и фото — для скачивания.', wait: 'Обычно до 10 секунд.' }, 'Показать копии', loadBackups);
    idleBox('#offsite-box', { what: 'Куда и когда отправлять зашифрованные копии вне дома.', wait: 'Обычно пара секунд.' }, 'Настроить копии вне дома', loadOffsite);
    idleBox('#bundle-box', { what: 'Один файл для переезда на другой сервер. Сборка — по кнопке, занимает 5–10 минут.', wait: 'Читаю состояние, до 10 секунд.' }, 'Показать пакеты', () => loadBundle());
  }
  $('#server-refresh').addEventListener('click', serverIdle);
  async function loadConnect() {
    $('#cx-base').textContent = BASE_URL;
    window.appsCard?.({ $, api, authFetch, fmtDate, toast });
    renderCode();
    try {
      if (!cxState.schema) cxState.schema = await api('/meta/schema');
      $('#cx-prompt').value = buildPrompt();
      renderSchema(cxState.schema);
    } catch (e) { $('#cx-prompt').value = buildPrompt(); toast(e.message); }
  }

  // ---- Wire up ----
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#login-error'); err.hidden = true;
    try { await login($('#login-username').value.trim(), $('#login-password').value); showApp(); }
    catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
  $('#logout-btn').addEventListener('click', () => { logout(); sessionStorage.setItem('dc_out', '1'); showLogin(); });
  $('#user-create-btn').addEventListener('click', () => openUserDialog(null));
  $('#user-form').addEventListener('submit', saveUser);
  $('#user-cancel').addEventListener('click', () => $('#user-dialog').close());
  $('#user-search-form').addEventListener('submit', (e) => { e.preventDefault(); userState.search = $('#user-search').value.trim(); userState.role = $('#user-role-filter').value; userState.page = 1; loadUsers(); });
  $('#users-prev').addEventListener('click', () => { userState.page = Math.max(1, userState.page - 1); loadUsers(); });
  $('#users-next').addEventListener('click', () => { userState.page += 1; loadUsers(); });
  $('#key-create-btn').addEventListener('click', openKeyDialog);
  $('#key-form').addEventListener('submit', createKey);
  $('#key-cancel').addEventListener('click', () => $('#key-dialog').close());
  $('#k-access').addEventListener('change', updateKeyScopeForm);
  $('#key-shown-close').addEventListener('click', () => $('#key-shown-dialog').close());
  $('#key-shown-dialog').addEventListener('close', () => { $('#key-shown-value').textContent = ''; });
  $('#key-dl-prompt').addEventListener('click', () => {
    downloadKeyPromptFile(lastIssuedKey); toast('Инструкция скачана');
  });
  $('#key-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('#key-shown-value').textContent); toast('Скопировано'); } catch { /* ignore */ } });
  $('#col-search-form').addEventListener('submit', (e) => { e.preventDefault(); colState.search = $('#col-search').value.trim(); renderCollections(); });
  $('#col-refresh').addEventListener('click', () => { colState.cache.clear(); loadCollections(true); });
  // Журнал
  $('#audit-form').addEventListener('submit', (e) => { e.preventDefault(); auditState.page = 1; auditState.entityId = ''; loadAudit(); });
  $('#audit-reset').addEventListener('click', () => { ['#audit-entity', '#audit-action', '#audit-user', '#audit-from', '#audit-to'].forEach((s) => { $(s).value = ''; }); auditState.entityId = ''; auditState.page = 1; loadAudit(); });
  $('#audit-prev').addEventListener('click', () => { auditState.page = Math.max(1, auditState.page - 1); loadAudit(); });
  $('#audit-next').addEventListener('click', () => { auditState.page += 1; loadAudit(); });
  // Подключение
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    const src = $(b.dataset.copy); const text = src.value != null && src.tagName === 'TEXTAREA' ? src.value : src.textContent;
    try { await navigator.clipboard.writeText(text); toast('Скопировано'); } catch { toast('Не удалось скопировать — выделите и скопируйте вручную'); }
  }));
  document.querySelectorAll('.cx-lang').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.cx-lang').forEach((x) => x.classList.toggle('active', x === b));
    cxState.lang = b.dataset.lang; renderCode();
  }));
  $('#cx-app').addEventListener('input', renderCode);
  $('#cx-coll').addEventListener('input', renderCode);
  $('#cx-issue-key').addEventListener('click', openKeyDialog);
  $('#cx-dl-prompt').addEventListener('click', () => {
    downloadKeyPromptFile(lastIssuedKey);
    toast('Инструкция скачана');
    $('#cx-prompt').value = buildPrompt();
  });
  $('#cx-dl-schema').addEventListener('click', async () => { try { download('datacore-schema.json', await fetchText('/meta/schema'), 'application/json'); } catch (e) { toast(e.message); } });
  $('#cx-dl-openapi').addEventListener('click', async () => { try { download('datacore-openapi.json', await fetchText('/meta/openapi.json'), 'application/json'); } catch (e) { toast(e.message); } });
  $('#cx-dl-guide').addEventListener('click', async () => { try { download('datacore-guide.md', await fetchText('/meta/guide'), 'text/markdown'); } catch (e) { toast(e.message); } });

  // ---- Boot ----
  // Уже вошли в «Рабочее место» (тот же сайт) администратором — второй раз логиниться не нужно
  if (!store.token && !sessionStorage.getItem('dc_out')) {
    try {
      const u = JSON.parse(localStorage.getItem('dca_user') || 'null');
      const acc = localStorage.getItem('dca_access'), ref = localStorage.getItem('dca_refresh');
      if (u && u.role === 'admin' && (acc || ref)) { store.token = acc || 'expired'; store.refresh = ref || ''; store.user = u; }
    } catch { /* приватный режим */ }
  }
  if (store.token) showApp(); else showLogin();
})();
