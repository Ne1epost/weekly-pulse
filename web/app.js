"use strict";
(() => {
  const webApp = window.Telegram?.WebApp;
  const view = document.getElementById("view");
  const tabbar = document.getElementById("tabbar");
  const who = document.getElementById("who");
  const overlay = document.getElementById("overlay");
  const toastEl = document.getElementById("toast");
  const haptic = () => { try { webApp?.HapticFeedback?.impactOccurred?.("light"); } catch { /* необязательно */ } };
  const sidebar = document.getElementById("sidebar");
  const widebar = document.getElementById("widebar");
  const rotate = document.getElementById("rotate");
  const wideBtn = document.getElementById("wideBtn");

  const STATUS = ["По плану", "Под риском", "Заблокирован", "Завершён"];
  const STAGES = ["Подготовка", "Проверка", "Подведение итогов", "Завершён"];
  const STAGE_SHORT = ["Подготовка", "Проверка", "Итоги", "Завершён"];
  const ROLES = { manager: "Начальник отдела", director: "Начальник управления",
    ceo: "CEO", admin: "Администратор" };
  const KIND = { task: "Задача", pilot: "Пилот", order: "Поручение" };
  const KIND_PLURAL = { task: "Задачи", pilot: "Пилоты", order: "Поручения" };
  const KIND_NEW = { task: "Новая задача", pilot: "Новый пилот", order: "Новое поручение" };
  const KIND_EDIT = { task: "Обновить задачу", pilot: "Обновить пилота", order: "Обновить поручение" };
  const TAB_OF = { task: "tasks", pilot: "pilots", order: "orders" };

  const ICONS = {
    home: '<path d="M3 11.2 12 4l9 7.2"/><path d="M5.5 10.4V20h13v-9.6"/>',
    target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".8"/>',
    check: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8.5 12.5 2.5 2.5 5-5.5"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    back: '<path d="m14.5 5-7 7 7 7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    users: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0M16 5.6a3 3 0 0 1 0 5.8M17.5 14.2A5 5 0 0 1 20.5 19"/>',
    archive: '<rect x="3.5" y="5" width="17" height="4" rx="1"/><path d="M5.5 9v10h13V9M10 13h4"/>',
    export: '<path d="M12 4v10m0 0 4-4m-4 4-4-4M5 16v3h14v-3"/>',
    order: '<path d="M6 4h9l3 3v13H6z"/><path d="M9 9h6M9 13h6M9 17h4"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    calendar: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16M9 14h2M13 14h2M9 17h2"/>',
    maximize: '<path d="M8 4H4v4M16 4h4v4M8 20H4v-4M16 20h4v-4"/>',
  };

  let state = null;
  let route = { name: "home", tab: "home" };
  let query = "";
  let dueFilter = "active";
  let busy = false;
  let calendarUrl = null;
  let forcedWide = false;
  let wideMode = false;

  const THEME_KEY = "pulse-theme-v2";
  let themeChoice = "auto";
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (["auto", "light", "dark"].includes(saved)) themeChoice = saved;
  } catch { /* storage is optional */ }

  /* ── helpers ── */

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };
  const add = (parent, tag, cls, text) => {
    const node = el(tag, cls, text);
    parent.append(node);
    return node;
  };
  const button = (label, cls, onClick) => {
    const node = el("button", cls, label);
    node.type = "button";
    if (onClick) node.onclick = onClick;
    return node;
  };
  const icon = (name) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = ICONS[name] || "";
    return svg;
  };

  const plural = (n, one, few, many) => {
    const m = n % 10, h = n % 100;
    return m === 1 && h !== 11 ? one : m >= 2 && m <= 4 && (h < 12 || h > 14) ? few : many;
  };
  const dayFmt = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", timeZone: "UTC" });
  const longFmt = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long", timeZone: "UTC" });
  const fmtDay = (iso) => dayFmt.format(new Date(iso + "T00:00:00Z")).replace(".", "");
  const fmtLong = (iso) => longFmt.format(new Date(iso + "T00:00:00Z"));
  const fmtStamp = (at) => fmtLong(at.slice(0, 10)) + ", " + at.slice(11, 16);

  const endFmt = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long", timeZone: "UTC" });
  function weekLabel(week) {
    const start = new Date(week + "T00:00:00Z");
    const end = new Date(start);
    end.setUTCDate(start.getUTCDate() + 6);
    if (start.getUTCMonth() === end.getUTCMonth()) {
      return start.getUTCDate() + "–" + endFmt.format(end);
    }
    return fmtDay(week) + " – " + endFmt.format(end);
  }
  function weekEndIso() {
    const end = new Date(state.reporting.week + "T00:00:00Z");
    end.setUTCDate(end.getUTCDate() + 6);
    return end.toISOString().slice(0, 10);
  }
  function daysTo(iso) {
    return Math.round((Date.parse(iso + "T00:00:00Z") - Date.parse(state.today + "T00:00:00Z")) / 86400000);
  }
  const isOverdue = (item) => item.status !== "Завершён" && daysTo(item.due) < 0;

  function dueLabel(item) {
    if (item.status === "Завершён") return "Срок " + fmtDay(item.due);
    const d = daysTo(item.due);
    if (d < 0) return "Просрочен на " + (-d) + " " + plural(-d, "день", "дня", "дней");
    if (d === 0) return "Сегодня";
    if (d === 1) return "Завтра";
    return fmtDay(item.due);
  }
  function dueBucket(item) {
    if (item.status === "Завершён") return "done";
    if (daysTo(item.due) < 0) return "overdue";
    return item.due <= weekEndIso() ? "week" : "later";
  }
  const bucketOrder = { overdue: 0, week: 1, later: 2, done: 3 };
  const sortItems = (a, b) =>
    bucketOrder[dueBucket(a)] - bucketOrder[dueBucket(b)] || a.due.localeCompare(b.due) || a.title.localeCompare(b.title, "ru");
  const attentionSort = (a, b) => {
    const rank = (x) => (x.status === "Заблокирован" ? 0 : x.status === "Под риском" ? 1 : 2);
    return rank(a) - rank(b) || a.due.localeCompare(b.due);
  };

  function noteFields(parent, prefix, values = []) {
    const inputs = [];
    for (let i = 0; i < 3; i += 1) {
      const input = document.createElement("textarea");
      input.className = "note-input";
      input.rows = 1;
      input.maxLength = 300;
      input.placeholder = prefix + " " + (i + 1);
      input.value = values[i] || "";
      input.setAttribute("aria-label", prefix + " " + (i + 1));
      parent.append(input);
      inputs.push(input);
    }
    return inputs;
  }

  function readNotes(parent, notes) {
    const wrap = el("div", "notes-read");
    for (const [title, values] of [
      ["Результаты за прошлую неделю", notes.done],
      ["Задачи на следующую неделю", notes.next],
    ]) {
      wrap.append(el("h3", null, title));
      const list = el("ol");
      for (const value of values) list.append(el("li", null, value));
      wrap.append(list);
    }
    parent.append(wrap);
  }

  function statusIndex(status) {
    return STATUS.indexOf(status);
  }

  function statusChip(status) {
    const index = STATUS.indexOf(status);
    return el("span", "chip s" + (index >= 0 ? index : 0), status);
  }
  function stats(rows) {
    const grid = el("div", "stats");
    for (const [value, label] of rows) {
      const box = el("div", "stat");
      box.append(el("b", null, String(value)), el("span", null, label));
      grid.append(box);
    }
    return grid;
  }
  function sectionTitle(root, text) {
    root.append(el("h2", "section-title", text));
  }
  function emptyBlock(title, text, actionLabel, action) {
    const box = el("div", "empty");
    box.append(el("b", null, title), el("span", null, text));
    if (actionLabel) box.append(button(actionLabel, "btn ghost", action));
    return box;
  }
  function head(root, title, opts = {}) {
    const wrap = el("div", "page-head");
    if (opts.back) {
      const backBtn = button("", "back", opts.back);
      backBtn.setAttribute("aria-label", "Назад");
      backBtn.append(icon("back"));
      wrap.append(backBtn);
    }
    const text = el("div", "page-head-text");
    text.append(el("h1", null, title));
    if (opts.sub) text.append(el("p", "sub", opts.sub));
    wrap.append(text);
    root.append(wrap);
    return wrap;
  }

  function toast(text, kind = "ok") {
    toastEl.textContent = text;
    toastEl.dataset.kind = kind;
    toastEl.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => toastEl.classList.remove("show"), 3200);
  }

  /* ── api ── */

  async function api(path, body, blob = false) {
    const headers = { "X-Telegram-Init-Data": webApp?.initData || "" };
    const init = { headers };
    if (body) {
      init.method = "POST";
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const response = await fetch(path, init);
    if (blob && response.ok) return response.blob();
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error((data && data.error) || "Не удалось выполнить запрос.");
    return data;
  }

  async function reload() {
    state = await api("/api/state");
    render();
  }

  /* ── navigation ── */

  function go(name, extra = {}) {
    route = { name, ...extra };
    render();
  }
  function tabRoute(tab) {
    if (tab === "pilots") return { name: "list", kind: "pilot", tab: "pilots" };
    if (tab === "tasks") return { name: "list", kind: "task", tab: "tasks" };
    if (tab === "orders") return { name: "list", kind: "order", tab: "orders" };
    if (tab === "more") return { name: "more", tab: "more" };
    return { name: "home", tab: "home" };
  }
  function goTab(tab) {
    query = "";
    dueFilter = "active";
    route = tabRoute(tab);
    render();
  }
  function back() {
    if (route.back) {
      route = route.back;
      render();
      return;
    }
    goTab(route.tab || "home");
  }
  function openItem(item, from) {
    const target = from || { name: "list", kind: item.kind, tab: TAB_OF[item.kind] };
    go("detail", {
      id: item.id,
      tab: target.tab || TAB_OF[item.kind],
      back: target,
    });
  }
  function openEditor(kind, id, from) {
    const target = from || { name: "list", kind, tab: TAB_OF[kind] };
    go("edit", {
      kind,
      id: id || null,
      tab: target.tab || TAB_OF[kind],
      back: target,
    });
  }

  /* ── theme ── */

  function applyTheme() {
    const scheme = themeChoice === "auto" ? webApp?.colorScheme || "auto" : themeChoice;
    document.documentElement.dataset.theme = scheme;
  }
  function setTheme(value) {
    themeChoice = value;
    try { localStorage.setItem(THEME_KEY, value); } catch { /* optional */ }
    applyTheme();
  }

  /* ── modal / toast ── */

  function closeOverlay() {
    overlay.hidden = true;
    overlay.replaceChildren();
  }
  function openSheet(build) {
    overlay.replaceChildren();
    const sheet = el("div", "sheet");
    build(sheet);
    overlay.append(sheet);
    overlay.hidden = false;
    overlay.onclick = (event) => { if (event.target === overlay) closeOverlay(); };
  }
  function ask({ title, text, confirm = "Удалить", danger = true }) {
    return new Promise((resolve) => {
      openSheet((sheet) => {
        sheet.append(el("h2", null, title));
        if (text) sheet.append(el("p", null, text));
        const actions = el("div", "sheet-actions");
        actions.append(button("Отмена", "btn ghost", () => { closeOverlay(); resolve(false); }));
        actions.append(button(confirm, "btn" + (danger ? " danger" : ""), () => { closeOverlay(); resolve(true); }));
        sheet.append(actions);
      });
    });
  }
  function askComment(title, text) {
    return new Promise((resolve) => {
      openSheet((sheet) => {
        sheet.append(el("h2", null, title));
        sheet.append(el("p", null, text));
        const label = el("label", "field");
        label.append(el("span", null, "Причина удаления"));
        const input = document.createElement("textarea");
        input.maxLength = 500;
        input.placeholder = "Например: дубль записи";
        label.append(input);
        sheet.append(label);
        const actions = el("div", "sheet-actions");
        actions.append(button("Отмена", "btn ghost", () => { closeOverlay(); resolve(null); }));
        actions.append(button("Удалить", "btn danger", () => {
          const value = input.value.trim();
          if (!value) { input.focus(); return; }
          closeOverlay();
          resolve(value);
        }));
        sheet.append(actions);
        setTimeout(() => input.focus(), 50);
      });
    });
  }

  /* ── screens ── */

  function isLandscape() {
    if (window.innerWidth >= 760) return true;
    const type = String(screen.orientation?.type || "");
    const angle = Number(screen.orientation?.angle || window.orientation || 0);
    return window.innerWidth > window.innerHeight || type.startsWith("landscape") || Math.abs(angle) === 90;
  }

  function computeWide() {
    return window.innerWidth >= 760 || forcedWide;
  }

  async function lockLandscape() {
    try { await webApp?.lockOrientation?.("landscape"); } catch { /* iOS может игнорировать */ }
    try { await screen.orientation?.lock?.("landscape"); } catch { /* необязательно */ }
  }

  async function enterWideMode() {
    if (!state?.user?.role) return;
    haptic();
    forcedWide = true;
    let fullscreen = false;
    try {
      if (webApp?.requestFullscreen) { await webApp.requestFullscreen(); fullscreen = true; }
    } catch { /* клиент может не поддерживать */ }
    if (!fullscreen) {
      try { await document.documentElement.requestFullscreen?.(); } catch { /* необязательно */ }
    }
    await lockLandscape();
    syncWide(true);
    setTimeout(() => { lockLandscape(); syncWide(); }, 400);
  }

  async function exitWideMode() {
    forcedWide = false;
    document.body.classList.remove("stage-rotate");
    rotate.hidden = true;
    try { await webApp?.exitFullscreen?.(); } catch { /* необязательно */ }
    try { await document.exitFullscreen?.(); } catch { /* необязательно */ }
    try { screen.orientation?.unlock?.(); } catch { /* необязательно */ }
    syncWide(true);
  }

  function syncStageRotation() {
    const shouldRotate = forcedWide && !isLandscape() && window.innerWidth < 760;
    document.body.classList.toggle("stage-rotate", Boolean(shouldRotate));
  }

  function syncWide(force = false) {
    const nextWide = computeWide() && Boolean(state?.user?.role);
    rotate.hidden = true;
    document.body.classList.toggle("wide", nextWide);
    syncStageRotation();
    if (nextWide !== wideMode || force) {
      wideMode = nextWide;
      render();
    }
  }

  function renderSidebar() {
    sidebar.replaceChildren();
    const brand = el("div", "side-brand");
    brand.append(el("div", "side-mark", "П"));
    const brandText = el("div");
    brandText.append(el("b", null, "Пульс недели"), el("span", null, "пульт руководителя"));
    brand.append(brandText);
    sidebar.append(brand);

    const activeTab = route.tab || "home";
    const items = [
      ["home", "Неделя", "home"],
      ["pilots", "Пилоты", "target"],
      ["tasks", "Задачи", "check"],
      ["orders", "Поручения", "order"],
    ];
    items.push(["dashboard",
      state.user.role === "manager" || state.user.role === "director" ? "Мои статусы" : "Дашборд",
      "chart"]);
    items.push(["more", "Ещё", "more"]);

    const nav = el("div");
    for (const [key, label, iconName] of items) {
      const item = el("button", "side-item");
      item.type = "button";
      const isActive = key === "dashboard"
        ? route.name === "dashboard" || route.name === "department"
        : key === activeTab;
      if (isActive) item.setAttribute("aria-current", "page");
      item.title = label;
      item.setAttribute("aria-label", label);
      item.append(icon(iconName), el("span", null, label));
      if (key === "pilots") {
        const count = state.items.filter((entry) => entry.kind === "pilot" && entry.status !== "Завершён").length;
        if (count) item.append(el("span", "n", count));
      }
      if (key === "tasks") {
        const count = state.items.filter((entry) => entry.kind === "task" && entry.status !== "Завершён").length;
        if (count) item.append(el("span", "n", count));
      }
      if (key === "orders") {
        const count = state.items.filter((entry) => entry.kind === "order" && entry.status !== "Завершён").length;
        if (count) item.append(el("span", "n", count));
      }
      item.onclick = () => {
        if (key === "dashboard") {
          go("dashboard", { tab: "more", back: { name: "more", tab: "more" } });
        } else {
          goTab(key);
        }
      };
      nav.append(item);
    }
    sidebar.append(el("div", "side-label", "Разделы"), nav);

    const report = el("div", "side-report");
    if (state.user.role === "manager" || state.user.role === "director") {
      const me = state.reporting.participants[0];
      report.append(
        el("b", null, me && me.submitted_at ? "Отчёт сдан" : "Отчёт не сдан"),
        el("span", null, state.reporting.due ? "Срок: " + fmtLong(state.reporting.due) : "Срок не назначен"),
      );
    } else {
      const total = state.reporting.participants.length;
      const submitted = state.reporting.participants.filter((person) => person.submitted_at).length;
      report.append(
        el("b", null, "Сдали " + submitted + " из " + total),
        el("span", null, "Неделя " + weekLabel(state.reporting.week)),
      );
    }
    sidebar.append(el("div", "side-label", "Отчётность"), report);

    const foot = el("div", "side-foot");
    if (forcedWide) {
      foot.append(button("Свернуть", "btn ghost block", exitWideMode));
    }
    const userCard = el("div", "side-user");
    const avatar = el("div", "ava");
    avatar.textContent = String(state.user.name || "?").trim().slice(0, 1).toUpperCase();
    const userText = el("div");
    userText.append(el("b", null, state.user.name), el("span", null, ROLES[state.user.role]));
    userCard.append(avatar, userText);
    foot.append(userCard);
    sidebar.append(foot);
  }

  function weekStrip() {
    const start = new Date(state.reporting.week + "T00:00:00Z");
    const names = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
    const strip = el("div", "week-strip");
    for (let i = 0; i < 7; i += 1) {
      const day = new Date(start);
      day.setUTCDate(start.getUTCDate() + i);
      const iso = day.toISOString().slice(0, 10);
      const cell = el("div", "week-day" + (iso === state.today ? " active" : ""));
      cell.append(el("span", null, names[i]), el("b", null, String(day.getUTCDate())));
      if (state.reporting.due === iso) cell.append(el("i", "dot"));
      strip.append(cell);
    }
    return strip;
  }

  function kpiGrid(rows) {
    const grid = el("div", "kpi-grid");
    for (const [value, label] of rows) {
      const box = el("div", "kpi");
      box.append(el("b", null, value), el("span", null, label));
      grid.append(box);
    }
    return grid;
  }

  function reportRing(value, total) {
    const ring = el("div", "ring-wide");
    ring.style.setProperty("--p", String(total ? Math.round((value / total) * 100) : 0));
    ring.dataset.label = value + "/" + total;
    return ring;
  }

  function showWideSuggestions(input, container) {
    const old = container.querySelector(".wb-suggest");
    if (old) old.remove();
    const query = input.value.trim().toLowerCase();
    if (query.length < 2) return;
    const matches = state.items.filter((item) => {
      const values = [item.title, item.owner, item.department, item.pilot ? item.pilot.title : ""];
      return values.filter(Boolean).some((value) => String(value).toLowerCase().includes(query));
    }).slice(0, 6);
    if (!matches.length) return;
    const list = el("div", "wb-suggest");
    for (const item of matches) {
      const row = el("button", "wb-suggest-row");
      row.type = "button";
      row.append(el("span", null, item.title), el("small", null, KIND[item.kind] + (item.department ? " · " + item.department : "")));
      row.onclick = () => {
        list.remove();
        openItem(item, { name: "home", tab: "home" });
      };
      list.append(row);
    }
    container.append(list);
  }

  function renderWidebar() {
    widebar.replaceChildren();
    const titles = {
      home: "Неделя",
      list: KIND_PLURAL[route.kind] || "Записи",
      detail: "Запись",
      edit: "Редактирование",
      more: "Ещё",
      dashboard: "Дашборд",
      department: route.dept || "Подразделение",
      users: "Пользователи",
      archive: "Архив",
      export: "Экспорт",
      subscribe: "Календарь",
      search: "Поиск",
    };
    const title = el("div", "wb-title");
    title.append(el("b", null, titles[route.name] || "Пульс недели"), el("span", null, "Неделя " + weekLabel(state.reporting.week)));
    widebar.append(title);

    const search = el("label", "wb-search");
    search.append(el("span", null, "⌕"));
    const input = document.createElement("input");
    input.type = "search";
    input.placeholder = "Поиск по записям";
    input.value = route.name === "search" ? route.q || "" : "";
    input.setAttribute("aria-label", "Поиск по записям");
    input.onkeydown = (event) => {
      if (event.key === "Escape") {
        const list = widebar.querySelector(".wb-suggest");
        if (list) list.remove();
        return;
      }
      if (event.key !== "Enter") return;
      const query = input.value.trim();
      if (query.length < 2) {
        toast("Введите минимум 2 символа", "error");
        return;
      }
      go("search", { q: query, tab: route.tab || "home", back: { name: "home", tab: "home" } });
    };
    input.oninput = () => showWideSuggestions(input, search);
    search.append(input);
    widebar.append(search);

    widebar.append(button("＋ Новая запись", "wb-add", newRecord));
    const avatar = el("div", "wb-ava");
    avatar.textContent = String(state.user.name || "?").trim().slice(0, 1).toUpperCase();
    avatar.setAttribute("title", state.user.name);
    avatar.onclick = () => goTab("more");
    widebar.append(avatar);
  }

  function newRecord() {
    if (state.user.role === "admin") {
      toast("Создание записей доступно руководителям", "error");
      return;
    }
    openSheet((sheet) => {
      sheet.append(el("h2", null, "Новая запись"));
      const actions = el("div", "form-actions");
      const add = (label, kind) => {
        actions.append(button(label, "btn block", () => {
          closeOverlay();
          openEditor(kind, null, { name: "home", tab: "home" });
        }));
      };
      if (["manager", "director"].includes(state.user.role)) {
        add("Новый пилот", "pilot");
        add("Новая задача", "task");
      } else if (state.user.role === "ceo") {
        add("Новое поручение", "order");
      }
      actions.append(button("Отмена", "btn ghost block", closeOverlay));
      sheet.append(actions);
    });
  }

  function renderSearch(root) {
    const query = (route.q || "").trim();
    if (wideMode) {
      root.append(el("h2", "section-title", "Результаты" + (query ? " · «" + query + "»" : "")));
    } else {
      head(root, "Поиск", { back: () => go("home", { tab: "home" }), sub: query ? "«" + query + "»" : "" });
    }
    if (query.length < 2) {
      root.append(emptyBlock("Введите запрос", "Минимум два символа."));
      return;
    }
    const needle = query.toLowerCase();
    const items = state.items.filter((item) => {
      const values = [item.title, item.owner, item.department, item.stage, item.pilot ? item.pilot.title : ""];
      return values.filter(Boolean).some((value) => String(value).toLowerCase().includes(needle));
    });
    if (!items.length) {
      root.append(emptyBlock("Ничего не найдено", "Попробуйте другой запрос."));
      return;
    }
    root.append(itemList(items, { name: "search", q: query, tab: route.tab || "home" }));
  }

  function render() {
    if (!state) return;
    document.body.classList.toggle("wide", wideMode);
    sidebar.hidden = !wideMode;
    widebar.hidden = !wideMode;
    if (wideMode) {
      renderSidebar();
      renderWidebar();
    }
    who.hidden = !state.user;
    wideBtn.hidden = !state.user?.role;
    if (state.user) {
      who.textContent = state.user.role
        ? `${ROLES[state.user.role]} · ${state.user.name}`
        : state.user.name;
    }
    if (!state.user || !state.user.role) {
      tabbar.hidden = true;
      view.replaceChildren();
      if (state.user) renderPending(); else renderRegistration();
      return;
    }

    tabbar.hidden = false;
    renderTabs();
    const root = el("div", "screen");
    view.replaceChildren(root);

    const deep = ["detail", "edit", "users", "archive", "export", "dashboard", "department", "subscribe", "search"].includes(route.name)
      || (route.name === "list" && Boolean(route.back));
    if (webApp?.BackButton) {
      if (deep) webApp.BackButton.show(); else webApp.BackButton.hide();
    }

    if (route.name === "home") renderHome(root);
    else if (route.name === "list") renderList(root, route.kind);
    else if (route.name === "detail") renderDetail(root, route.id);
    else if (route.name === "edit") renderEditor(root, route.kind, route.id);
    else if (route.name === "more") renderMore(root);
    else if (route.name === "users") renderUsers(root);
    else if (route.name === "archive") renderArchive(root);
    else if (route.name === "export") renderExport(root);
    else if (route.name === "dashboard") renderDashboard(root);
    else if (route.name === "department") renderDepartment(root, route.dept);
    else if (route.name === "subscribe") renderSubscribe(root);
    else if (route.name === "search") renderSearch(root);
    else renderHome(root);

    window.scrollTo(0, 0);
  }

  function renderTabs() {
    const tabs = [
      ["home", "Неделя", "home"],
      ["pilots", "Пилоты", "target"],
      ["tasks", "Задачи", "check"],
      ["orders", "Поручения", "order"],
      ["more", "Ещё", "more"],
    ];
    const active = route.tab || "home";
    tabbar.replaceChildren();
    for (const [key, label, iconName] of tabs) {
      const tab = el("button", "tab");
      tab.type = "button";
      if (key === active) tab.setAttribute("aria-current", "page");
      tab.append(icon(iconName), el("span", null, label));
      tab.onclick = () => goTab(key);
      tabbar.append(tab);
    }
  }

  function renderHome(root) {
    const leader = ["ceo", "admin"].includes(state.user.role);
    root.classList.add("home-screen", leader ? "home-leader" : "home-manager");
    head(root, leader ? "Пульс" : "Моя неделя", { sub: "Неделя " + weekLabel(state.reporting.week) });
    if (wideMode) {
      root.append(weekStrip());
      if (leader) {
        const pilots = state.items.filter((item) => item.kind === "pilot");
        const active = pilots.filter((item) => item.status !== "Завершён");
        const submitted = state.reporting.participants.filter((person) => person.submitted_at).length;
        root.append(kpiGrid([
          [active.length, "активных пилотов"],
          [active.filter((item) => item.status === "Заблокирован" || item.status === "Под риском").length, "в риске"],
          [state.items.filter((item) => item.kind === "task" && isOverdue(item)).length, "просрочено"],
          [submitted + "/" + state.reporting.participants.length, "сдали отчёт"],
        ]));
      } else {
        const mine = state.items.filter((item) => item.kind !== "order" && item.status !== "Завершён");
        root.append(kpiGrid([
          [state.reporting.participants[0]?.submitted_at ? "сдан" : "нет", "отчёт"],
          [mine.filter(isOverdue).length, "просрочено"],
          [mine.filter((item) => dueBucket(item) === "week").length, "на неделе"],
          [mine.filter((item) => item.status === "Заблокирован").length, "заблокировано"],
        ]));
      }
    }
    if (leader) leaderHome(root); else managerHome(root);
  }

  function managerHome(root) {
    const report = state.reporting;
    const me = report.participants[0];
    const submitted = Boolean(me && me.submitted_at);
    const card = el("section", "card report-card");
    if (wideMode) {
      const draft = (me && me.draft) || { done: [], next: [] };
      const filled = [...(draft.done || []), ...(draft.next || [])]
        .filter((value) => value && String(value).trim()).length;
      card.append(reportRing(submitted ? 6 : filled, 6));
    }
    const line = el("div", "report-state " + (submitted ? "ok" : "warn"));
    line.append(el("span", null, submitted ? "✓" : "•"));
    line.append(el("span", null, submitted ? "Отчёт сдан" : "Отчёт не сдан"));
    card.append(line);
    if (submitted) {
      card.append(el("p", "sub", "Сдан " + fmtStamp(me.submitted_at)));
    } else if (report.due) {
      card.append(el("p", "sub", "Срок: " + fmtLong(report.due)));
    } else {
      card.append(el("p", "sub", "Срок на эту неделю ещё не назначен"));
    }
    if (!submitted) {
      const draft = (me && me.draft) || null;
      card.append(el("h3", null, "Результаты за прошлую неделю"));
      const doneInputs = noteFields(card, "Результат", draft ? draft.done : []);
      card.append(el("h3", null, "Задачи на следующую неделю"));
      const nextInputs = noteFields(card, "Задача", draft ? draft.next : []);
      const draftStatus = el("p", "hint draft-status", draft ? "Черновик восстановлен" : "");
      card.append(draftStatus);
      let draftTimer;
      const scheduleDraft = () => {
        draftStatus.textContent = "Сохраняем черновик…";
        clearTimeout(draftTimer);
        draftTimer = setTimeout(async () => {
          try {
            await api("/api/reporting/draft", {
              week: state.reporting.week,
              notes: {
                done: doneInputs.map((input) => input.value.trim()),
                next: nextInputs.map((input) => input.value.trim()),
              },
            });
            draftStatus.textContent = "Черновик сохранён";
          } catch (error) {
            draftStatus.textContent = error.message;
          }
        }, 700);
      };
      for (const input of [...doneInputs, ...nextInputs]) {
        input.addEventListener("input", scheduleDraft);
      }
      const submit = button("Сдать отчёт", "btn block report-submit");
      submit.onclick = () => {
        clearTimeout(draftTimer);
        const done = doneInputs.map((input) => input.value.trim());
        const next = nextInputs.map((input) => input.value.trim());
        if (done.some((value) => !value) || next.some((value) => !value)) {
          toast("Заполните все 6 пунктов отчёта", "error");
          return;
        }
        submitReport({ done, next });
      };
      card.append(el("p", "hint", "Если изменений нет, отчёт всё равно нужно сдать — это подтверждение, что неделя проверена."));
      card.append(submit);
    } else if (me.notes) {
      readNotes(card, me.notes);
    } else {
      card.append(el("p", "hint", "Отчёт сдан без блока 3+3."));
    }
    root.append(card);

    const mine = state.items.filter((item) => item.kind !== "order");
    const active = mine.filter((item) => item.status !== "Завершён");
    const overdue = active.filter(isOverdue).length;
    const week = active.filter((item) => dueBucket(item) === "week").length;
    const blocked = active.filter((item) => item.status === "Заблокирован").length;
    root.append(stats([[overdue, "просрочено"], [week, "на неделе"], [blocked, "заблокировано"]]));

    const orders = state.items.filter((item) => item.kind === "order");
    const attention = active
      .filter((item) => isOverdue(item) || item.status === "Заблокирован" || item.status === "Под риском")
      .sort(attentionSort)
      .slice(0, 4);
    if (attention.length) {
      sectionTitle(root, "Требует внимания");
      root.append(itemList(attention, { name: "home", tab: "home" }));
    } else if (!active.length && !orders.length) {
      root.append(emptyBlock(
        "Пока нет записей",
        "Заведите пилот или задачу — они появятся на этой неделе.",
        "Создать пилот",
        () => openEditor("pilot", null, { name: "home", tab: "home" }),
      ));
    }
    if (orders.length) {
      const row = el("button", "list-row");
      row.type = "button";
      row.append(icon("order"), el("span", null, "Поручения"), el("span", "count", orders.length), el("span", "chev", "›"));
      row.onclick = () => go("list", { kind: "order", tab: "orders", back: { name: "home", tab: "home" } });
      root.append(row);
    }
  }

  function leaderHome(root) {
    const pilots = state.items.filter((item) => item.kind === "pilot");
    const active = pilots.filter((item) => item.status !== "Завершён");
    const pulse = el("section", "card pulse-card");
    pulse.append(el("h2", null, "Активные пилоты · " + active.length));
    pulse.append(stats([
      [active.filter((item) => item.status === "Заблокирован").length, "заблокировано"],
      [active.filter((item) => item.status === "Под риском").length, "под риском"],
      [active.filter((item) => item.status === "По плану").length, "по плану"],
    ]));
    root.append(pulse);

    reportingCard(root);

    const risk = active
      .filter((item) => item.status === "Заблокирован" || item.status === "Под риском" || isOverdue(item))
      .sort(attentionSort)
      .slice(0, 5);
    if (risk.length) {
      sectionTitle(root, "Требует внимания");
      root.append(itemList(risk, { name: "home", tab: "home" }));
    } else if (!active.length) {
      root.append(emptyBlock("Активных пилотов нет", "Как только руководители заведут пилоты, здесь появится пульс."));
    }

    if (state.user.role === "admin") {
      const pending = (state.users || []).filter((user) => !user.role);
      if (pending.length) {
        const card = el("section", "card");
        card.append(el("h2", null, "Заявки на доступ · " + pending.length));
        const names = pending.slice(0, 3).map((user) => user.name).join(", ");
        card.append(el("p", "hint", names + (pending.length > 3 ? " и ещё " + (pending.length - 3) : "")));
        card.append(button("Открыть пользователей", "btn ghost block", () => {
          go("users", { tab: "more", back: { name: "home", tab: "home" } });
        }));
        root.append(card);
      }
    }
  }

  function reportingCard(root) {
    const report = state.reporting;
    const total = report.participants.length;
    const submitted = report.participants.filter((person) => person.submitted_at).length;
    const pending = report.participants.filter((person) => !person.submitted_at);
    const card = el("section", "card");
    const top = el("div", "card-head");
    top.append(el("h2", null, "Отчётность недели"), el("span", "muted", submitted + " из " + total));
    card.append(top);

    if (wideMode) {
      card.append(reportRing(submitted, total));
    } else {
      const bar = el("div", "bar" + (total && submitted === total ? " ok" : ""));
      const fill = el("i");
      fill.style.width = (total ? Math.round((submitted / total) * 100) : 0) + "%";
      bar.append(fill);
      card.append(bar);
    }

    card.append(el("p", "hint", report.due ? "Срок: " + fmtLong(report.due) : "Срок на неделю пока не назначен"));
    if (pending.length) {
      const names = pending.slice(0, 4).map((person) => person.name).join(", ");
      card.append(el("p", "hint", "Не сдали: " + names + (pending.length > 4 ? " и ещё " + (pending.length - 4) : "")));
    } else if (total) {
      card.append(el("p", "hint", "Все руководители сдали отчёт."));
    }

    if (state.user.role !== "manager") {
      const withNotes = report.participants.filter((person) => person.submitted_at && person.notes);
      if (withNotes.length) {
        card.append(el("h3", null, "Отчёты 3+3"));
        for (const person of withNotes) {
          const details = el("details", "note-person");
          details.append(el("summary", null, person.name + (person.department ? " · " + person.department : "")));
          details.append(el("h4", null, "Результаты"));
          const doneList = el("ol");
          for (const value of person.notes.done) doneList.append(el("li", null, value));
          details.append(doneList);
          details.append(el("h4", null, "Планы"));
          const nextList = el("ol");
          for (const value of person.notes.next) nextList.append(el("li", null, value));
          details.append(nextList);
          card.append(details);
        }
      }
    }

    if (state.user.role === "admin") {
      const form = el("form", "report-form");
      const field = el("label", "field");
      field.append(el("span", null, "Срок сдачи за эту неделю"));
      const input = document.createElement("input");
      input.type = "date";
      input.name = "due";
      input.value = report.due || "";
      field.append(input);
      form.append(field);
      const actions = el("div", "report-actions");
      const save = button("Сохранить срок", "btn ghost");
      save.onclick = () => reschedule(input.value);
      const remind = button("Напомнить · " + pending.length, "btn");
      remind.disabled = !pending.length;
      remind.onclick = () => remindPending(input.value);
      actions.append(save, remind);
      form.append(actions);
      form.addEventListener("submit", (event) => event.preventDefault());
      card.append(form);
    }

    root.append(card);
  }

  function itemList(items, from) {
    const list = el("div", "list");
    for (const item of items) list.append(itemCard(item, from));
    return list;
  }

  function itemCard(item, from) {
    const card = el("button", "item");
    card.type = "button";
    card.dataset.status = String(statusIndex(item.status));
    const top = el("div", "item-top");
    top.append(el("div", "item-title", item.title));
    top.append(statusChip(item.status));
    card.append(top);
    const meta = el("div", "item-meta");
    meta.append(el("span", isOverdue(item) ? "overdue" : null, dueLabel(item)));
    if (item.department) meta.append(el("span", null, item.department));
    if (item.kind === "pilot" && item.stage) meta.append(el("span", null, item.stage));
    if (item.kind === "task" && item.pilot
        && !(from && from.name === "detail" && from.id === item.pilot.id)) {
      meta.append(el("span", null, item.pilot.title));
    }
    if (item.kind === "pilot") {
      const count = state.items.filter((entry) => entry.kind === "task" && entry.pilot_id === item.id).length;
      if (count) meta.append(el("span", null, count + " " + plural(count, "задача", "задачи", "задач")));
    }
    card.append(meta);
    card.onclick = () => openItem(item, from);
    return card;
  }

  /* ── lists ── */

  function renderList(root, kind) {
    const all = state.items.filter((item) => item.kind === kind);
    const active = all.filter((item) => item.status !== "Завершён");
    const done = all.filter((item) => item.status === "Завершён");
    const canCreate = (["manager", "director"].includes(state.user.role) && kind !== "order")
      || (state.user.role === "ceo" && kind === "order");

    const activeWord = active.length === 1 ? "активный" : "активных";
    const doneWord = done.length === 1 ? "завершён" : "завершено";
    head(root, KIND_PLURAL[kind], {
      sub: all.length ? active.length + " " + activeWord + " · " + done.length + " " + doneWord : "",
      back: route.back ? () => { route = route.back; render(); } : undefined,
    });

    if (canCreate && !wideMode) {
      const create = button("＋ " + KIND_NEW[kind], "btn block list-action", () => {
        openEditor(kind, null, { name: "list", kind, tab: route.tab });
      });
      root.append(create);
    }

    if (all.length > 4 && !wideMode) {
      const search = document.createElement("input");
      search.className = "search";
      search.type = "search";
      search.placeholder = "Поиск по названию, отделу, ответственному";
      search.value = query;
      search.oninput = (event) => { query = event.target.value; paint(); };
      root.append(search);
    }

    const filters = el("div", "segmented");
    const options = [["active", "Активные"], ["overdue", "Просрочено"], ["week", "На неделе"], ["later", "Позже"], ["done", "Завершённые"]];
    const segButtons = [];
    for (const [key, label] of options) {
      const seg = button(label, "seg");
      seg.setAttribute("aria-pressed", key === dueFilter ? "true" : "false");
      seg.onclick = () => {
        dueFilter = key;
        for (const item of segButtons) item.setAttribute("aria-pressed", item === seg ? "true" : "false");
        paint();
      };
      segButtons.push(seg);
      filters.append(seg);
    }
    root.append(filters);

    const rows = el("div", "list");
    root.append(rows);

    const matches = (item) => {
      if (!query.trim()) return true;
      const needle = query.trim().toLowerCase();
      return [item.title, item.owner, item.department, item.stage]
        .filter(Boolean).some((value) => String(value).toLowerCase().includes(needle));
    };

    function paint() {
      rows.replaceChildren();
      const pool = dueFilter === "done"
        ? done
        : active.filter((item) => dueFilter === "active" || dueBucket(item) === dueFilter);
      const visible = pool.filter(matches).sort(sortItems);
      for (const item of visible) {
        rows.append(itemCard(item, { name: "list", kind, tab: route.tab }));
      }
      if (!visible.length) {
        rows.append(emptyBlock(
          all.length ? "Ничего не найдено" : "Пока нет записей",
          all.length ? "Попробуйте другой фильтр или запрос." : "Создайте первую запись — она появится здесь.",
        ));
      }
    }

    paint();
  }

  /* ── detail ── */

  function renderDetail(root, id) {
    const item = [...state.items, ...state.archived].find((entry) => entry.id === id);
    if (!item) {
      goTab(route.tab || "home");
      return;
    }
    head(root, item.title, { back });

    const chips = el("div", "chips");
    chips.append(statusChip(item.status));
    if (isOverdue(item)) chips.append(el("span", "chip s2", "Просрочен"));
    root.append(chips);

    const metaParts = [KIND[item.kind]];
    if (item.department) metaParts.push(item.department);
    if (item.owner) metaParts.push("Ответственный: " + item.owner);
    root.append(el("p", "meta-line", metaParts.join("\u00a0· ")));

    if (item.pilot) {
      const row = el("div", "pilot-link");
      row.append(el("span", "muted", "Пилот"), button(item.pilot.title, "link", () => {
        const pilot = state.items.find((entry) => entry.id === item.pilot.id);
        if (pilot) openItem(pilot, { name: "detail", id: item.id, tab: route.tab });
      }));
      root.append(row);
    }

    if (item.kind === "pilot") {
      const idx = Math.max(0, STAGES.indexOf(item.stage));
      const steps = el("div", "steps");
      STAGE_SHORT.forEach((label, i) => {
        const step = el("div", "step" + (i < idx ? " done" : i === idx ? " cur" : ""));
        step.append(el("i"), el("span", null, label));
        steps.append(step);
      });
      root.append(steps);

      if (item.goal) {
        const card = el("section", "card");
        card.append(el("h3", null, "Цель пилота"), el("p", null, item.goal));
        root.append(card);
      }
      if (item.criteria) {
        const card = el("section", "card");
        card.append(el("h3", null, "Критерии успешности"));
        const list = el("ul");
        for (const line of item.criteria.split("\n").filter((value) => value.trim())) {
          list.append(el("li", null, line));
        }
        card.append(list);
        root.append(card);
      }
      if (item.metric) {
        const card = el("section", "card");
        card.append(el("h3", null, "Показатель"));
        const kv = el("div", "kv");
        kv.append(el("span", null, item.metric), el("b", null, item.actual + " из " + item.target));
        card.append(kv);
        const bar = el("div", "bar");
        const fill = el("i");
        fill.style.width = Math.min(100, Math.round((item.actual / item.target) * 100)) + "%";
        bar.append(fill);
        card.append(bar);
        root.append(card);
      }
    }

    if (item.note) {
      const card = el("section", "card");
      card.append(el("h3", null, "Комментарий"), el("p", null, item.note));
      root.append(card);
    }

    if (item.kind === "pilot") {
      const tasks = state.items.filter((entry) => entry.kind === "task" && entry.pilot_id === item.id);
      if (tasks.length) {
        const done = tasks.filter((entry) => entry.status === "Завершён").length;
        sectionTitle(root, "Задачи пилота · " + tasks.length + (done ? " · готово " + done : ""));
        root.append(itemList(tasks, { name: "detail", id: item.id, tab: route.tab }));
      }
    }

    const history = el("details", "card");
    const summary = el("summary", null, "История обновлений · " + item.history.length);
    history.append(summary);
    const timeline = el("div", "timeline");
    for (const entry of item.history.slice(0, 10)) {
      const row = el("div", "timeline-item");
      row.append(el("b", null, fmtStamp(entry.at) + " · " + entry.status));
      if (entry.note) row.append(el("span", null, entry.note));
      timeline.append(row);
    }
    history.append(timeline);
    root.append(history);

    const commentsCard = el("section", "card comments");
    commentsCard.append(el("h2", null, "Комментарии · " + ((item.comments && item.comments.length) || 0)));
    for (const comment of item.comments || []) {
      const block = el("div", "comment");
      const head = el("div", "comment-head");
      head.append(el("span", null, comment.author + " · " + fmtStamp(comment.at)));
      const canEdit = comment.author_id === state.user.id;
      const canDelete = canEdit || state.user.role === "admin";
      if (canEdit || canDelete) {
        const tools = el("span", "comment-actions");
        if (canEdit) {
          tools.append(button("Изменить", "btn text", async () => {
            const text = await editCommentSheet(comment);
            if (!text) return;
            try {
              const scroll = window.scrollY;
              await api("/api/comments/edit", { id: comment.id, text });
              state = await api("/api/state");
              render();
              window.scrollTo(0, scroll);
              toast("Комментарий обновлён");
            } catch (error) {
              toast(error.message, "error");
            }
          }));
        }
        if (canDelete) {
          tools.append(button("Удалить", "btn text", async () => {
            if (!(await ask({ title: "Удалить комментарий?", text: "Комментарий исчезнет из карточки.", confirm: "Удалить" }))) return;
            try {
              const scroll = window.scrollY;
              await api("/api/comments/delete", { id: comment.id });
              state = await api("/api/state");
              render();
              window.scrollTo(0, scroll);
              toast("Комментарий удалён");
            } catch (error) {
              toast(error.message, "error");
            }
          }));
        }
        head.append(tools);
      }
      block.append(head);
      block.append(el("p", "comment-text", comment.text));
      commentsCard.append(block);
    }
    if (!item.deletion) {
      const input = document.createElement("textarea");
      input.id = "commentInput";
      input.className = "comment-input";
      input.rows = 2;
      input.maxLength = 500;
      input.placeholder = "Комментарий к записи";
      commentsCard.append(input);
      const send = button("Отправить", "btn ghost");
      send.onclick = async () => {
        const text = input.value.trim();
        if (!text) {
          toast("Напишите комментарий", "error");
          return;
        }
        send.disabled = true;
        try {
          await api("/api/comments", { itemId: item.id, text });
          const scroll = window.scrollY;
          state = await api("/api/state");
          render();
          window.scrollTo(0, scroll);
          toast("Комментарий добавлен");
        } catch (error) {
          toast(error.message, "error");
        } finally {
          send.disabled = false;
        }
      };
      commentsCard.append(send);
    }
    root.append(commentsCard);

    if (item.deletion) {
      const banner = el("div", "banner danger");
      banner.append(el("b", null, "Задача удалена"));
      banner.append(el("p", null, fmtStamp(item.deletion.at) + " · " + item.deletion.actor));
      banner.append(el("p", null, item.deletion.comment));
      root.append(banner);
      return;
    }

    const own = item.owner === state.user.name && (item.department || "") === (state.user.department || "");
    const canEdit = ["manager", "director"].includes(state.user.role) && own;
    const canDelete = item.kind === "task"
      && (state.user.role === "admin" || (["manager", "director"].includes(state.user.role) && own));
    const actions = el("div", "form-actions");
    if (canEdit) {
      actions.append(button("Обновить", "btn block", () => {
        openEditor(item.kind, item.id, { name: "detail", id: item.id, tab: route.tab });
      }));
    }
    if (canDelete) {
      actions.append(button("Удалить задачу", "btn ghost block", () => deleteTask(item)));
    }
    actions.append(button("Добавить в календарь", "btn ghost block", () => {
      downloadCalendar(item.id).catch((error) => toast(error.message, "error"));
    }));
    root.append(actions);
  }

  /* ── editor ── */

  function renderEditor(root, kind, id) {
    const item = id ? [...state.items, ...state.archived].find((entry) => entry.id === id) : null;
    const isNew = !item;
    head(root, isNew ? KIND_NEW[kind] : KIND_EDIT[kind], { back, sub: KIND[kind] });

    const form = el("form", "card");
    const title = document.createElement("input");
    title.name = "title";
    title.required = true;
    title.maxLength = 160;
    title.value = item?.title || "";
    field(form, "Название", title, true);

    const due = document.createElement("input");
    due.name = "due";
    due.type = "date";
    due.required = true;
    due.value = item?.due || "";
    field(form, "Срок реализации", due, true);

    if (state.user.role === "ceo" && kind === "order") {
      const owner = document.createElement("select");
      owner.name = "ownerId";
      owner.required = true;
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "Выберите руководителя";
      owner.append(placeholder);
      for (const manager of state.managers) {
        const option = document.createElement("option");
        option.value = manager.id;
        option.textContent = manager.department ? manager.name + " · " + manager.department : manager.name;
        owner.append(option);
      }
      owner.value = "";
      field(form, "Руководитель", owner, true);
    }

    const status = document.createElement("select");
    status.name = "status";
    for (const value of STATUS) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      status.append(option);
    }
    status.value = item?.status || STATUS[0];
    field(form, "Текущий статус", status, true);

    if (kind === "task" && ["manager", "director"].includes(state.user.role)) {
      const pilots = state.items
        .filter((entry) => entry.kind === "pilot")
        .sort((a, b) => Number(a.status === "Завершён") - Number(b.status === "Завершён")
          || a.title.localeCompare(b.title, "ru"));
      const pilot = document.createElement("select");
      pilot.name = "pilotId";
      const none = document.createElement("option");
      none.value = "";
      none.textContent = "Без пилота";
      pilot.append(none);
      for (const entry of pilots) {
        const option = document.createElement("option");
        option.value = entry.id;
        option.textContent = entry.title + (entry.status === "Завершён" ? " · завершён" : "");
        pilot.append(option);
      }
      pilot.value = item?.pilot_id ? String(item.pilot_id) : "";
      field(form, "Пилот", pilot, false);
    }

    if (kind === "pilot") {
      const goal = document.createElement("textarea");
      goal.name = "goal";
      goal.required = true;
      goal.maxLength = 300;
      goal.value = item?.goal || "";
      field(form, "Цель пилота", goal, true);

      const criteria = document.createElement("textarea");
      criteria.name = "criteria";
      criteria.required = true;
      criteria.maxLength = 700;
      criteria.value = item?.criteria || "";
      field(form, "Критерии успешности — по одному на строку", criteria, true);

      const metric = el("fieldset");
      metric.append(el("legend", null, "Измеримый критерий (необязательно)"));
      for (const [name, label, maxLength, value] of [
        ["metric", "Показатель", 120, item?.metric || ""],
        ["actual", "Факт", 9, item?.actual ?? ""],
        ["target", "Цель", 9, item?.target ?? ""],
      ]) {
        const input = document.createElement("input");
        input.name = name;
        input.maxLength = maxLength;
        input.value = value;
        field(metric, label, input, false);
      }
      form.append(metric);

      const stage = document.createElement("select");
      stage.name = "stage";
      for (const value of STAGES) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value;
        stage.append(option);
      }
      stage.value = item?.stage || STAGES[0];
      field(form, "Этап пилота", stage, true);
    }

    const note = document.createElement("textarea");
    note.name = "note";
    note.maxLength = 500;
    note.value = item?.note || "";
    field(form, "Что изменилось, следующий шаг или риск", note, false);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      save.disabled = true;
      cancel.disabled = true;
      const data = Object.fromEntries(new FormData(form));
      const body = {
        kind,
        title: data.title,
        due: data.due,
        status: data.status,
        note: data.note || "",
      };
      if (item) body.id = item.id;
      if (state.user.role === "ceo" && kind === "order") body.ownerId = data.ownerId;
      if (kind === "task") body.pilotId = data.pilotId || "";
      if (kind === "pilot") {
        body.goal = data.goal;
        body.criteria = data.criteria;
        body.metric = data.metric || "";
        body.actual = data.actual || "";
        body.target = data.target || "";
        body.stage = data.stage;
      }
      try {
        const result = await api("/api/items", body);
        state = await api("/api/state");
        toast("Сохранено");
        go("detail", { id: result.id, tab: TAB_OF[kind], back: { name: "list", kind, tab: TAB_OF[kind] } });
      } catch (error) {
        toast(error.message, "error");
      } finally {
        busy = false;
        save.disabled = false;
        cancel.disabled = false;
      }
    });

    const actions = el("div", "form-actions");
    const save = button("Сохранить", "btn block");
    save.type = "submit";
    const cancel = button("Отмена", "btn ghost block", back);
    actions.append(save, cancel);
    form.append(actions);
    root.append(form);
  }

  function field(parent, label, input, required) {
    const wrapper = el("label", "field");
    const caption = el("span", null, label);
    if (required) caption.append(el("em", null, " *"));
    wrapper.append(caption, input);
    parent.append(wrapper);
    return input;
  }

  /* ── users / archive / export / more ── */

  function renderUsers(root) {
    if (state.user.role !== "admin") {
      go("more", { tab: "more" });
      return;
    }
    head(root, "Пользователи", { back: () => go("more", { tab: "more" }), sub: "Заявки подтверждает администратор" });
    const users = [...(state.users || [])].sort((a, b) =>
      Number(Boolean(a.role)) - Number(Boolean(b.role)) || a.name.localeCompare(b.name, "ru"));
    const cards = [];
    const search = document.createElement("input");
    search.className = "search";
    search.type = "search";
    search.placeholder = "Поиск по имени, отделу, роли";
    search.setAttribute("aria-label", "Поиск участников");
    const noMatch = el("p", "hint", "Никого не найдено");
    noMatch.hidden = true;
    if (users.length > 4) root.append(search);
    search.oninput = () => {
      const needle = search.value.trim().toLowerCase();
      let shown = 0;
      for (const card of cards) {
        const hit = !needle || card.dataset.search.includes(needle);
        card.hidden = !hit;
        if (hit) shown += 1;
      }
      noMatch.hidden = shown > 0;
    };
    for (const user of users) {
      const card = el("section", "card");
      const top = el("div", "item-top");
      top.append(el("div", "item-title", user.name));
      if (!user.role) top.append(el("span", "chip s1", "Заявка"));
      card.append(top);
      const meta = [user.department, user.role ? ROLES[user.role] : "просит: " + ROLES[user.requested_role]];
      card.append(el("p", "hint", meta.filter(Boolean).join(" · ")));
      const form = el("form", "role-form");
      const select = document.createElement("select");
      select.name = "role";
      for (const [key, label] of Object.entries(ROLES)) {
        const option = document.createElement("option");
        option.value = key;
        option.textContent = label;
        select.append(option);
      }
      select.value = user.role || user.requested_role;
      form.append(select);
      const save = button(user.role ? "Сохранить" : "Подтвердить", "btn ghost");
      const originalRole = user.role || user.requested_role;
      if (user.role) save.hidden = true;
      select.onchange = () => { save.hidden = select.value === originalRole; };
      save.onclick = async () => {
        save.disabled = true;
        try {
          await api("/api/roles", { id: user.id, role: select.value });
          state = await api("/api/state");
          toast("Роль обновлена");
          render();
        } catch (error) {
          toast(error.message, "error");
        } finally {
          save.disabled = false;
        }
      };
      form.append(save);
      form.addEventListener("submit", (event) => event.preventDefault());
      card.append(form);
      if (user.id !== state.user.id) {
        const actions = el("div", "user-actions");
        actions.append(button("Удалить участника", "btn ghost danger-text", async () => {
          const ok = await ask({
            title: "Удалить участника?",
            text: "Вместе с доступом удалятся его записи, комментарии, отчёты и календарь. Это необратимо.",
            confirm: "Удалить",
          });
          if (!ok) return;
          try {
            await api("/api/users/delete", { id: user.id });
            state = await api("/api/state");
            toast("Участник удалён");
            render();
          } catch (error) {
            toast(error.message, "error");
          }
        }));
        card.append(actions);
      }
      card.append(el("p", "hint", "Telegram ID " + user.id));
      card.dataset.search = [user.name, user.department, ROLES[user.role] || ROLES[user.requested_role] || ""]
        .join(" ").toLowerCase();
      cards.push(card);
      root.append(card);
    }
    root.append(noMatch);
  }

  function renderArchive(root) {
    if (state.user.role === "ceo") {
      go("more", { tab: "more" });
      return;
    }
    head(root, "Архив", { back: () => go("more", { tab: "more" }) });
    if (!state.archived.length) {
      root.append(emptyBlock("Архив пуст", "Удалённые задачи появятся здесь вместе с причиной."));
      return;
    }
    const list = el("div", "list");
    for (const item of state.archived) {
      const card = el("button", "item");
      card.type = "button";
      const top = el("div", "item-top");
      top.append(el("div", "item-title", item.title));
      top.append(statusChip(item.status));
      card.append(top);
      const meta = el("div", "item-meta");
      meta.append(el("span", null, "Удалено " + fmtStamp(item.deletion.at)));
      meta.append(el("span", null, item.deletion.actor));
      card.append(meta);
      card.onclick = () => openItem(item, { name: "archive", tab: "more" });
      list.append(card);
    }
    root.append(list);
  }

  function renderExport(root) {
    head(root, "Экспорт в Excel", { back: () => go("more", { tab: "more" }) });
    const form = el("form", "card");
    if (state.user.role === "ceo" || state.user.role === "admin") {
      const departments = [...new Set(state.items.map((item) => item.department).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, "ru"));
      const select = document.createElement("select");
      select.name = "department";
      const all = document.createElement("option");
      all.value = "";
      all.textContent = "Все подразделения";
      select.append(all);
      for (const department of departments) {
        const option = document.createElement("option");
        option.value = department;
        option.textContent = department;
        select.append(option);
      }
      field(form, "Подразделение", select, false);
    }
    const kind = document.createElement("select");
    kind.name = "kind";
    const allKinds = document.createElement("option");
    allKinds.value = "";
    allKinds.textContent = "Все записи";
    kind.append(allKinds);
    for (const [key, label] of Object.entries(KIND)) {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = label;
      kind.append(option);
    }
    field(form, "Тип записей", kind, false);

    const start = document.createElement("input");
    start.type = "date";
    start.name = "start";
    field(form, "Обновлены с", start, false);

    const end = document.createElement("input");
    end.type = "date";
    end.name = "end";
    field(form, "Обновлены по", end, false);

    form.append(el("p", "hint", "За период берётся последнее обновление каждой записи в выбранных датах. Без дат выгружаются текущие статусы."));

    const download = button("Скачать Excel", "btn block");
    download.type = "submit";
    form.append(download);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      download.disabled = true;
      try {
        const blob = await api("/api/export", Object.fromEntries(new FormData(form)), true);
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "weekly-pulse.xlsx";
        link.click();
        toast("Файл готов");
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch (error) {
        toast(error.message, "error");
      } finally {
        download.disabled = false;
      }
    });
    root.append(form);
  }

  function renderDashboard(root) {
    if (state.user.role !== "ceo" && state.user.role !== "admin") {
      renderMyDashboard(root);
      return;
    }
    head(root, "Дашборд", {
      back: () => go("more", { tab: "more" }),
      sub: "Неделя " + weekLabel(state.reporting.week),
    });
    const departments = new Map();
    const bucket = (name) => {
      const key = name || "Без подразделения";
      if (!departments.has(key)) {
        departments.set(key, { name: key, pilots: 0, blocked: 0, risk: 0, tasks: 0, overdue: 0, managers: 0, submitted: 0 });
      }
      return departments.get(key);
    };
    for (const person of state.reporting.participants || []) {
      const entry = bucket(person.department);
      entry.managers += 1;
      if (person.submitted_at) entry.submitted += 1;
    }
    for (const item of state.items) {
      const entry = bucket(item.department);
      if (item.kind === "pilot" && item.status !== "Завершён") {
        entry.pilots += 1;
        if (item.status === "Заблокирован") entry.blocked += 1;
        if (item.status === "Под риском") entry.risk += 1;
      }
      if (item.kind === "task" && item.status !== "Завершён") {
        entry.tasks += 1;
        if (isOverdue(item)) entry.overdue += 1;
      }
    }
    const rows = [...departments.values()].sort((a, b) =>
      (b.blocked + b.risk + b.overdue) - (a.blocked + a.risk + a.overdue)
      || a.name.localeCompare(b.name, "ru"));
    const total = rows.reduce((acc, entry) => ({
      pilots: acc.pilots + entry.pilots,
      attention: acc.attention + entry.blocked + entry.risk,
      overdue: acc.overdue + entry.overdue,
      submitted: acc.submitted + entry.submitted,
      managers: acc.managers + entry.managers,
    }), { pilots: 0, attention: 0, overdue: 0, submitted: 0, managers: 0 });

    root.append(stats([
      [total.pilots, "пилотов"],
      [total.attention, "в риске"],
      [total.overdue, "просрочено"],
    ]));

    const reportCard = el("section", "card");
    reportCard.append(el("h2", null, "Отчётность"));
    reportCard.append(el("p", "hint", "Сдали " + total.submitted + " из " + total.managers + " руководителей"));
    const reportBar = el("div", "bar" + (total.managers && total.submitted === total.managers ? " ok" : ""));
    const reportFill = el("i");
    reportFill.style.width = (total.managers ? Math.round((total.submitted / total.managers) * 100) : 0) + "%";
    reportBar.append(reportFill);
    reportCard.append(reportBar);
    root.append(reportCard);

    sectionTitle(root, "По отделам");
    if (!rows.length) {
      root.append(emptyBlock("Нет данных", "Как только появятся пилоты и руководители, здесь будет сводка."));
      return;
    }
    for (const entry of rows) {
      const card = el("section", "card dept dept-link");
      const open = () => go("department", {
        dept: entry.name,
        tab: "more",
        back: { name: "dashboard", tab: "more", back: { name: "more", tab: "more" } },
      });
      card.setAttribute("role", "button");
      card.tabIndex = 0;
      card.setAttribute("aria-label", "Открыть отдел " + entry.name);
      card.onclick = open;
      card.onkeydown = (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
      };
      const top = el("div", "card-head");
      top.append(el("h2", null, entry.name));
      top.append(el("span", "muted", entry.submitted + " из " + entry.managers + " отчётов"));
      card.append(top);
      const chips = el("div", "chips");
      if (entry.blocked) chips.append(el("span", "chip s2", "Заблокировано " + entry.blocked));
      if (entry.risk) chips.append(el("span", "chip s1", "Под риском " + entry.risk));
      if (entry.overdue) chips.append(el("span", "chip s2", "Просрочено " + entry.overdue));
      if (!chips.children.length) chips.append(el("span", "chip s0", "Без рисков"));
      card.append(chips);
      const meta = el("div", "dept-stats");
      meta.append(el("span", null, "Пилоты: " + entry.pilots));
      meta.append(el("span", null, "Задачи: " + entry.tasks));
      card.append(meta);
      if (wideMode) {
        const progress = el("div", "bar");
        const fill = el("i");
        fill.style.width = (entry.managers ? Math.round((entry.submitted / entry.managers) * 100) : 0) + "%";
        progress.append(fill);
        card.append(progress);
      }
      root.append(card);
    }
  }

  function renderMyDashboard(root) {
    head(root, "Мои статусы", {
      back: () => go("more", { tab: "more" }),
      sub: "Неделя " + weekLabel(state.reporting.week),
    });
    const items = state.items;
    const active = items.filter((item) => item.status !== "Завершён");
    const attention = active.filter((item) => item.status === "Заблокирован" || item.status === "Под риском");
    if (!items.length) {
      root.append(emptyBlock("Пока нет записей", "Создайте пилот или задачу — здесь появится сводка по статусам."));
      return;
    }
    root.append(stats([
      [active.length, "в работе"],
      [attention.length, "в риске"],
      [items.filter(isOverdue).length, "просрочено"],
    ]));
    sectionTitle(root, "По статусам");
    for (const status of STATUS) {
      const subset = items.filter((item) => item.status === status);
      const card = el("section", "card");
      const top = el("div", "card-head");
      top.append(el("h2", null, status), el("span", "muted", String(subset.length)));
      card.append(top);
      if (!subset.length) {
        card.append(el("p", "hint", "Нет записей в этом статусе."));
      } else {
        const list = el("div", "list");
        for (const item of subset) {
          list.append(itemCard(item, { name: "dashboard", tab: "more", back: { name: "more", tab: "more" } }));
        }
        card.append(list);
      }
      root.append(card);
    }
    const overdue = items.filter(isOverdue);
    if (overdue.length) {
      sectionTitle(root, "Просрочено");
      const list = el("div", "list");
      for (const item of overdue) {
        list.append(itemCard(item, { name: "dashboard", tab: "more", back: { name: "more", tab: "more" } }));
      }
      root.append(list);
    }
  }

  function renderDepartment(root, name) {
    if (state.user.role !== "ceo" && state.user.role !== "admin") {
      go("more", { tab: "more" });
      return;
    }
    head(root, name || "Подразделение", {
      back: () => go("dashboard", { tab: "more", back: { name: "more", tab: "more" } }),
      sub: "Подразделение · неделя " + weekLabel(state.reporting.week),
    });
    const items = state.items.filter((item) => (item.department || "Без подразделения") === name);
    const people = (state.reporting.participants || []).filter((person) => person.department === name);
    const pilots = items.filter((item) => item.kind === "pilot");
    const active = pilots.filter((item) => item.status !== "Завершён");
    const tasks = items.filter((item) => item.kind === "task");
    const overdue = tasks.filter((item) => isOverdue(item));
    const submitted = people.filter((person) => person.submitted_at).length;

    root.append(stats([
      [active.length, "пилотов"],
      [active.filter((item) => item.status === "Заблокирован" || item.status === "Под риском").length, "в риске"],
      [overdue.length, "просрочено"],
    ]));

    const card = el("section", "card");
    const top = el("div", "card-head");
    top.append(el("h2", null, "Отчётность"), el("span", "muted", submitted + " из " + people.length));
    card.append(top);
    const bar = el("div", "bar" + (people.length && submitted === people.length ? " ok" : ""));
    const fill = el("i");
    fill.style.width = (people.length ? Math.round((submitted / people.length) * 100) : 0) + "%";
    bar.append(fill);
    card.append(bar);
    const pending = people.filter((person) => !person.submitted_at).map((person) => person.name);
    if (pending.length) card.append(el("p", "hint", "Не сдали: " + pending.join(", ")));
    root.append(card);

    if (pilots.length) {
      sectionTitle(root, "Пилоты");
      root.append(itemList(pilots, { name: "department", dept: name, tab: "more" }));
    }
    if (tasks.length) {
      sectionTitle(root, "Задачи");
      root.append(itemList(tasks, { name: "department", dept: name, tab: "more" }));
    }
    if (!items.length) {
      root.append(emptyBlock("Нет записей", "В этом подразделении пока нет пилотов и задач."));
    }
  }

  function downloadCalendar(itemId) {
    const suffix = itemId ? "?item=" + itemId : "";
    const headers = { "X-Telegram-Init-Data": webApp?.initData || "" };
    return fetch("/api/calendar" + suffix, { headers }).then(async (response) => {
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error((data && data.error) || "Не удалось получить календарь.");
      }
      const blob = await response.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "weekly-pulse.ics";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      toast("Календарь скачан");
    });
  }

  function renderSubscribe(root) {
    head(root, "Календарь", {
      back: () => go("more", { tab: "more" }),
      sub: "Подписка на сроки",
    });
    const card = el("section", "card");
    card.append(el("p", null, "Подключите календарь к «Пульсу недели»: сроки задач и пилотов, а также сдача отчёта будут обновляться автоматически."));
    if (!calendarUrl) {
      card.append(button("Получить ссылку на календарь", "btn block", async () => {
        try {
          const result = await api("/api/calendar/token", {});
          calendarUrl = result.url;
          render();
          toast("Ссылка готова");
        } catch (error) {
          toast(error.message, "error");
        }
      }));
    } else {
      const input = document.createElement("input");
      input.id = "calUrl";
      input.className = "cal-url";
      input.readOnly = true;
      input.value = calendarUrl;
      input.setAttribute("aria-label", "Ссылка для подписки");
      card.append(input);
      const actions = el("div", "cal-actions");
      actions.append(button("Скопировать", "btn ghost", copyCalendarLink));
      actions.append(button("Обновить ссылку", "btn text", async () => {
        try {
          const result = await api("/api/calendar/token", {});
          calendarUrl = result.url;
          render();
          toast("Ссылка обновлена");
        } catch (error) {
          toast(error.message, "error");
        }
      }));
      card.append(actions);
      card.append(el("p", "hint", "Ссылка — секрет: кто её получил, видит ваши сроки. Обновление отключает старую ссылку."));
    }
    root.append(card);
    root.append(button("Скачать .ics сейчас", "btn ghost block", () => {
      downloadCalendar().catch((error) => toast(error.message, "error"));
    }));
  }

  async function copyCalendarLink() {
    if (!calendarUrl) return;
    try {
      await navigator.clipboard.writeText(calendarUrl);
      toast("Ссылка скопирована");
    } catch {
      const input = document.getElementById("calUrl");
      if (input) {
        input.select();
        document.execCommand("copy");
        toast("Ссылка скопирована");
      } else {
        toast("Не удалось скопировать", "error");
      }
    }
  }

  function renderMore(root) {
    head(root, "Ещё");
    const role = state.user.role;
    const rows = [];
    if (role === "ceo" || role === "admin") {
      rows.push(["Дашборд", "chart", "", () => {
        go("dashboard", { tab: "more", back: { name: "more", tab: "more" } });
      }]);
    } else {
      rows.push(["Мои статусы", "chart", "", () => {
        go("dashboard", { tab: "more", back: { name: "more", tab: "more" } });
      }]);
    }
    if (role !== "ceo") {
      rows.push(["Архив", "archive", String(state.archived.length || ""), () => {
        go("archive", { tab: "more", back: { name: "more", tab: "more" } });
      }]);
    }
    if (role === "admin") {
      const pending = (state.users || []).filter((user) => !user.role).length;
      rows.push(["Пользователи", "users", pending ? String(pending) : "", () => {
        go("users", { tab: "more", back: { name: "more", tab: "more" } });
      }]);
    }
    rows.push(["Экспорт", "export", "", () => {
      go("export", { tab: "more", back: { name: "more", tab: "more" } });
    }]);
    rows.push(["Календарь", "calendar", "", () => {
      go("subscribe", { tab: "more", back: { name: "more", tab: "more" } });
    }]);

    for (const [label, iconName, count, action] of rows) {
      const row = el("button", "list-row");
      row.type = "button";
      row.append(icon(iconName), el("span", null, label));
      if (count) row.append(el("span", "count", count));
      row.append(el("span", "chev", "›"));
      row.onclick = action;
      root.append(row);
    }

    const themeCard = el("section", "card");
    themeCard.append(el("h2", null, "Оформление"));
    const label = el("label", "field");
    label.append(el("span", null, "Тема"));
    const select = document.createElement("select");
    select.id = "themeSelect";
    for (const [value, text] of [["auto", "Системная"], ["light", "Светлая"], ["dark", "Тёмная"]]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      select.append(option);
    }
    select.value = themeChoice;
    select.onchange = () => setTheme(select.value);
    label.append(select);
    themeCard.append(label);
    root.append(themeCard);

    const about = el("section", "card");
    about.append(el("h2", null, "О приложении"));
    about.append(el("p", "hint", "Пульс недели — прототип трекера задач, пилотов и поручений в Telegram."));
    about.append(el("p", "hint", "Роль: " + ROLES[role] + " · " + state.user.name));
    root.append(about);
  }

  /* ── registration ── */

  function renderRegistration() {
    head(view, "Регистрация", { sub: "Заявка на доступ к «Пульсу недели»" });
    const form = el("form", "card");
    const name = document.createElement("input");
    name.name = "name";
    name.required = true;
    name.maxLength = 100;
    field(form, "Имя", name, true);

    const department = document.createElement("input");
    department.name = "department";
    department.required = true;
    department.maxLength = 120;
    field(form, "Подразделение", department, true);

    const role = document.createElement("select");
    role.name = "role";
    role.required = true;
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Выберите роль";
    role.append(placeholder);
    for (const key of ["manager", "director"]) {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = ROLES[key];
      role.append(option);
    }
    field(form, "Желаемая роль", role, true);
    form.append(el("p", "hint", "CEO и администратора назначает администратор в разделе «Пользователи»."));

    const submit = button("Отправить заявку", "btn block");
    submit.type = "submit";
    form.append(submit);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      submit.disabled = true;
      try {
        await api("/api/register", Object.fromEntries(new FormData(form)));
        state = await api("/api/state");
        toast("Заявка отправлена");
        render();
      } catch (error) {
        toast(error.message, "error");
      } finally {
        submit.disabled = false;
      }
    });
    view.append(form);
  }

  function renderPending() {
    head(view, "Заявка на рассмотрении", {
      sub: "Запрошенная роль: " + (ROLES[state.user.requested_role] || "—"),
    });
    view.append(el("p", "hint", "Администратор подтвердит доступ. После этого откройте приложение заново или нажмите «Проверить статус»."));
    const check = button("Проверить статус", "btn block");
    check.onclick = async () => {
      check.disabled = true;
      try {
        await reload();
      } catch (error) {
        toast(error.message, "error");
      } finally {
        check.disabled = false;
      }
    };
    view.append(check);
  }

  function renderNoAuth() {
    view.replaceChildren();
    head(view, "Пульс недели");
    const card = el("section", "card");
    card.append(el("p", null, "Откройте приложение через кнопку в Telegram-боте — в браузере вход недоступен."));
    view.append(card);
  }

  /* ── actions ── */

  async function submitReport(notes) {
    try {
      await api("/api/reporting/submit", { week: state.reporting.week, notes });
      await reload();
      toast("Отчёт сдан");
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function reschedule(due) {
    if (!due) {
      toast("Выберите дату", "error");
      return;
    }
    try {
      const result = await api("/api/reporting", { action: "reschedule", week: state.reporting.week, due });
      if (result.changed) {
        await reload();
        toast("Срок обновлён");
      } else {
        toast("Дата не изменилась");
      }
    } catch (error) {
      toast(error.message, "error");
    }
  }

  async function remindPending(due) {
    try {
      const result = await api("/api/reporting", { action: "remind", week: state.reporting.week, due });
      toast(`Отправлено: ${result.sent} · ошибок: ${result.failed} · без чата: ${result.unreachable}`);
      await reload();
    } catch (error) {
      toast(error.message, "error");
    }
  }

  function editCommentSheet(comment) {
    return new Promise((resolve) => {
      openSheet((sheet) => {
        sheet.append(el("h2", null, "Изменить комментарий"));
        const input = document.createElement("textarea");
        input.className = "comment-input";
        input.maxLength = 500;
        input.value = comment.text;
        sheet.append(input);
        const actions = el("div", "sheet-actions");
        actions.append(button("Отмена", "btn ghost", () => { closeOverlay(); resolve(null); }));
        actions.append(button("Сохранить", "btn", () => {
          const value = input.value.trim();
          if (!value) { input.focus(); return; }
          closeOverlay();
          resolve(value);
        }));
        sheet.append(actions);
        setTimeout(() => input.focus(), 50);
      });
    });
  }

  async function deleteTask(item) {
    const comment = await askComment(
      "Удалить задачу?",
      "Задача уйдёт в архив, напоминания остановятся. История сохранится.",
    );
    if (!comment) return;
    try {
      await api("/api/items/delete", { id: item.id, comment });
      await reload();
      toast("Задача в архиве");
      goTab("tasks");
    } catch (error) {
      toast(error.message, "error");
    }
  }

  /* ── boot ── */

  let bootApplied = false;
  const bootScreen = (() => {
    try {
      const query = new URLSearchParams(location.search).get("s");
      return decodeURIComponent(query || webApp?.initDataUnsafe?.start_param || "");
    } catch {
      return "";
    }
  })();

  function applyBootScreen() {
    if (bootApplied) return;
    bootApplied = true;
    if (!bootScreen) return;
    if (bootScreen === "pilots") route = tabRoute("pilots");
    else if (bootScreen === "tasks") route = tabRoute("tasks");
    else if (bootScreen === "orders") route = tabRoute("orders");
    else if (bootScreen === "subscribe") {
      route = { name: "subscribe", tab: "more", back: { name: "more", tab: "more" } };
    } else if (bootScreen === "dashboard" && ["ceo", "admin"].includes(state?.user?.role)) {
      route = { name: "dashboard", tab: "more", back: { name: "more", tab: "more" } };
    } else if (bootScreen === "report") {
      route = { name: "home", tab: "home" };
      setTimeout(() => document.querySelector(".report-card")?.scrollIntoView({ block: "start", behavior: "smooth" }), 250);
    }
  }

  webApp?.ready();
  webApp?.expand();
  webApp?.onEvent?.("themeChanged", applyTheme);
  webApp?.onEvent?.("fullscreenChanged", () => {
    if (webApp?.isFullscreen || !forcedWide) return;
    forcedWide = false;
    syncWide(true);
  });
  webApp?.BackButton?.onClick(back);
  applyTheme();

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !overlay.hidden) closeOverlay();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !state?.user?.role) return;
    if (route.name === "home" || route.name === "list") {
      api("/api/state").then((next) => { state = next; render(); }).catch(() => {});
    }
  });

  wideBtn?.addEventListener("click", enterWideMode);
  document.getElementById("rotateCancel")?.addEventListener("click", exitWideMode);
  document.getElementById("rotateRetry")?.addEventListener("click", async () => {
    try { await webApp?.lockOrientation?.("landscape"); } catch { /* необязательно */ }
    try { await screen.orientation?.lock?.("landscape"); } catch { /* необязательно */ }
    toast("Поверните телефон горизонтально");
    setTimeout(() => syncWide(true), 300);
  });
  window.addEventListener("resize", () => syncWide());
  window.addEventListener("orientationchange", () => setTimeout(() => syncWide(), 250));
  screen.orientation?.addEventListener?.("change", () => setTimeout(() => syncWide(), 250));
  window.visualViewport?.addEventListener?.("resize", () => syncWide());
  webApp?.onEvent?.("viewportChanged", () => setTimeout(() => syncWide(), 120));

  if (!webApp?.initData) {
    renderNoAuth();
  } else {
    api("/api/state")
      .then((next) => {
        state = next;
        wideMode = computeWide() && Boolean(next.user?.role);
        document.body.classList.toggle("wide", wideMode);
        applyBootScreen();
        render();
      })
      .catch((error) => {
        view.replaceChildren();
        const card = el("section", "card");
        card.append(el("h2", null, "Не удалось загрузить"));
        card.append(el("p", "hint", error.message));
        card.append(button("Повторить", "btn block", () => location.reload()));
        view.append(card);
      });
  }
})();
