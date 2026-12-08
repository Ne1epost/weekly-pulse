const webApp = window.Telegram?.WebApp;
const identity = document.getElementById("identity");
const message = document.getElementById("message");
const sections = document.getElementById("sections");
const content = document.getElementById("content");
const statuses = ["По плану", "Под риском", "Заблокирован", "Завершён"];
const stages = ["Подготовка", "Проверка", "Подведение итогов", "Завершён"];
const kinds = {task: "Задачи", pilot: "Пилоты", order: "Поручения"};
let state;
let section = "pilot";
let activeItem;

const theme = document.getElementById("theme");
let dueFilter = "all";

function applyTheme() {
  const resolved = theme.value === "auto" ? webApp?.colorScheme : theme.value;
  document.documentElement.dataset.theme = resolved || "auto";
}

try {
  const savedTheme = localStorage.getItem("pulse-theme");
  if (["auto", "light", "dark"].includes(savedTheme)) theme.value = savedTheme;
} catch {
  // The theme can still be changed for the current session.
}
theme.addEventListener("change", () => {
  applyTheme();
  try {
    localStorage.setItem("pulse-theme", theme.value);
  } catch {
    // Storage is optional in embedded browsers.
  }
});
webApp?.onEvent("themeChanged", applyTheme);
applyTheme();

function add(parent, tag, text) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  parent.append(element);
  return element;
}

function formatDate(value) {
  return new Intl.DateTimeFormat("ru", {dateStyle: "long", timeZone: "UTC"})
    .format(new Date(value.slice(0, 10) + "T00:00:00Z"));
}

async function api(path, body, download = false) {
  const options = {headers: {"X-Telegram-Init-Data": webApp.initData}};
  if (body) {
    options.method = "POST";
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  if (response.ok && download) return response.blob();
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function field(form, label, name, value, options = {}) {
  const wrapper = add(form, "label", label);
  const input = add(wrapper, options.choices ? "select" : options.multiline ? "textarea" : "input");
  input.name = name;
  input.required = !options.optional;
  if (options.choices) {
    for (const [key, caption] of options.choices) {
      add(input, "option", caption).value = key;
    }
  } else {
    if (options.type) input.type = options.type;
    if (options.limit) input.maxLength = options.limit;
  }
  input.value = value;
}

function editor(item = {}) {
  const form = add(content, "form");
  const kind = item.kind || section;
  add(form, "h2", item.id ? "Обновление" : "Новая запись");
  field(form, "Название", "title", item.title ?? "", {limit: 160});
  field(form, "Срок реализации", "due", item.due ?? "", {type: "date"});
  if (state.user.role === "ceo") {
    field(form, "Руководитель", "ownerId", "", {
      choices: [["", "Выберите руководителя"], ...state.managers.map(
        ({id, name, department}) => [id, department ? name + " · " + department : name])],
    });
  }
  field(form, "Текущий статус", "status", item.status ?? statuses[0], {
    choices: statuses.map((value) => [value, value]),
  });
  if (kind === "pilot") {
    field(form, "Цель пилота", "goal", item.goal ?? "", {multiline: true, limit: 300});
    field(form, "Критерии успешности — по одному на строку", "criteria", item.criteria ?? "",
      {multiline: true, limit: 700});
    const metric = add(form, "fieldset");
    add(metric, "legend", "Измеримый критерий (необязательно)");
    field(metric, "Показатель", "metric", item.metric ?? "", {optional: true, limit: 120});
    field(metric, "Факт", "actual", item.actual ?? "", {optional: true, limit: 9});
    field(metric, "Цель", "target", item.target ?? "", {optional: true, limit: 9});
    field(form, "Этап пилота", "stage", item.stage ?? stages[0], {
      choices: stages.map((value) => [value, value]),
    });
  }
  field(form, "Что изменилось, следующий шаг или риск", "note", item.note ?? "",
    {multiline: true, optional: true, limit: 500});
  const save = add(form, "button", "Сохранить");
  const cancel = add(form, "button", "Отмена");
  cancel.type = "button";
  cancel.onclick = () => { activeItem = undefined; render(); };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    save.disabled = true;
    cancel.disabled = true;
    for (const button of sections.querySelectorAll("button")) button.disabled = true;
    message.textContent = "";
    try {
      await api("/api/items", {...Object.fromEntries(new FormData(form)), kind, id: item.id});
      activeItem = undefined;
      message.textContent = "Сохранено.";
      await refresh();
    } catch (error) {
      message.textContent = error.message;
      if (activeItem === undefined) render();
    } finally {
      save.disabled = false;
      cancel.disabled = false;
      for (const button of sections.querySelectorAll("button")) button.disabled = false;
    }
  });
}

function describe(parent, entry, kind) {
  add(parent, "p", entry.status + " · срок " + formatDate(entry.due));
  if (kind === "pilot") {
    const step = stages.indexOf(entry.stage) + 1;
    add(parent, "p", "Этап " + step + " из " + stages.length + " · " + entry.stage);
    add(parent, "h3", "Цель пилота");
    add(parent, "p", entry.goal).className = "note";
    add(parent, "h3", "Критерии успешности");
    const list = add(parent, "ul");
    for (const line of entry.criteria.split("\n").filter((line) => line.trim())) add(list, "li", line);
    if (entry.metric) {
      const label = entry.metric + " · " + entry.actual + " из " + entry.target;
      add(parent, "p", label);
      const meter = add(parent, "progress");
      meter.max = entry.target;
      meter.value = Math.min(entry.actual, entry.target);
      meter.setAttribute("aria-label", label);
    }
  }
  if (entry.note) add(parent, "p", entry.note).className = "note";
}

function statusTag(parent, status) {
  const index = statuses.indexOf(status);
  const badge = add(parent, "span", undefined, "status-tag");
  badge.dataset.status = index;
  const icon = add(badge, "span", ["✓", "⚠︎", "⛔︎", "✓"][index]);
  icon.setAttribute("aria-hidden", "true");
  add(badge, "span", status);
}

function dueBucket(item) {
  if (item.status === statuses[3]) return "complete";
  if (item.due < state.today) return "overdue";
  const end = new Date(state.today + "T00:00:00Z");
  end.setUTCDate(end.getUTCDate() + (7 - end.getUTCDay()) % 7);
  return item.due <= end.toISOString().slice(0, 10) ? "week" : "later";
}

function pilotFilters(items) {
  const controls = add(content, "nav");
  controls.setAttribute("aria-label", "Сроки пилотов");
  const groups = {all: "Все", overdue: "Просрочено", week: "На этой неделе", later: "Позже"};
  for (const [key, caption] of Object.entries(groups)) {
    const count = key === "all" ? items.length : items.filter((item) => dueBucket(item) === key).length;
    const button = add(controls, "button", caption + " · " + count);
    button.setAttribute("aria-pressed", key === dueFilter);
    button.onclick = () => {
      dueFilter = key;
      render();
      content.querySelector('nav [aria-pressed="true"]').focus();
    };
  }
}

function deletionForm(parent, item) {
  const panel = add(parent, "details");
  add(panel, "summary", "Удалить задачу");
  const form = add(panel, "form");
  add(form, "p", "Задача переместится в архив, а напоминания остановятся.");
  field(form, "Причина удаления", "comment", "", {multiline: true, limit: 500});
  const confirm = add(form, "button", "Удалить задачу");
  form.onsubmit = async (event) => {
    event.preventDefault();
    confirm.disabled = true;
    message.textContent = "";
    try {
      await api("/api/items/delete", {id: item.id, comment: form.elements.comment.value});
      await refresh();
      message.textContent = "Задача перемещена в архив.";
    } catch (error) {
      message.textContent = error.message;
    } finally {
      confirm.disabled = false;
    }
  };
}

function card(item) {
  const details = add(content, "details");
  const summary = add(details, "summary");
  add(summary, "strong", item.title);
  const meta = add(summary, "div", undefined, "item-meta");
  statusTag(meta, item.status);
  const overdue = dueBucket(item) === "overdue" ? "Просрочен · " : "";
  add(meta, "span", overdue + formatDate(item.due));
  if (item.department) add(meta, "span", item.department);
  if (item.kind === "pilot") {
    add(meta, "span", item.stage);
  }
  const body = add(details, "div");
  body.className = "entry";
  add(body, "p", [item.owner, item.department].filter(Boolean).join(" · "));
  describe(body, item, item.kind);
  if (item.deletion) {
    add(body, "p", "Удалено " + formatDate(item.deletion.at) + " · " + item.deletion.actor);
    add(body, "p", item.deletion.comment).className = "note";
  } else if (state.user.role === "manager") {
    add(body, "button", "Обновить").onclick = () => { activeItem = item; render(); };
  }
  if (!item.deletion && item.kind === "task" && ["admin", "manager"].includes(state.user.role)) {
    deletionForm(body, item);
  }
  const history = add(body, "details");
  add(history, "summary", "История обновлений (" + item.history.length + ")");
  for (const entry of item.history) {
    const revision = add(history, "div");
    revision.className = "entry";
    add(revision, "strong", formatDate(entry.at) + " · " + entry.title);
    describe(revision, entry, item.kind);
  }
}

const roles = {manager: "Начальник отдела", ceo: "CEO", admin: "Администратор"};
const roleChoices = Object.entries(roles);

async function submitProfile(form, path, extra = {}) {
  const button = form.querySelector("button");
  button.disabled = true;
  message.textContent = "";
  try {
    await api(path, {...Object.fromEntries(new FormData(form)), ...extra});
    await refresh();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function registration() {
  const form = add(content, "form");
  add(form, "h2", "Регистрация");
  field(form, "Имя", "name", "", {limit: 100});
  field(form, "Наименование подразделения", "department", "", {limit: 120});
  field(form, "Желаемая роль", "role", "", {
    choices: [["", "Выберите роль"], ...roleChoices],
  });
  add(form, "button", "Отправить заявку");
  form.onsubmit = (event) => {
    event.preventDefault();
    submitProfile(form, "/api/register");
  };
}

function usersPanel() {
  add(content, "h2", "Пользователи");
  const users = [...state.users].sort((a, b) => Number(Boolean(a.role)) - Number(Boolean(b.role)));
  for (const user of users) {
    const details = add(content, "details");
    add(details, "summary", [user.name, user.department, roles[user.role] || "Заявка"].filter(Boolean).join(" · "));
    add(details, "p", "Запрошенная роль: " + roles[user.requested_role] + " · Telegram ID " + user.id);
    const form = add(details, "form");
    field(form, "Роль", "role", user.role || user.requested_role, {choices: roleChoices});
    add(form, "button", user.role ? "Сохранить роль" : "Подтвердить роль");
    form.onsubmit = (event) => {
      event.preventDefault();
      submitProfile(form, "/api/roles", {id: user.id});
    };
  }
}

function reportingPanel() {
  const {week, due, participants} = state.reporting;
  const isManager = state.user.role === "manager";
  const isAdmin = state.user.role === "admin";
  add(content, "h2", "Отчётность");
  add(content, "p", "Неделя с " + formatDate(week) + (due ? " · срок " + formatDate(due) : " · срок не назначен"));
  if (isManager) {
    const submitted = participants[0]?.submitted_at;
    if (submitted) {
      add(content, "p", "Отчёт сдан " + formatDate(submitted) +
        (due && submitted.slice(0, 10) > due ? " · после срока" : ""));
      return;
    }
    add(content, "p", "Проверьте задачи, пилоты и поручения. Если изменений нет, отчёт всё равно можно сдать.");
    const button = add(content, "button", "Сдать отчёт");
    button.onclick = async () => {
      button.disabled = true;
      message.textContent = "";
      try {
        await api("/api/reporting/submit", {week});
        await refresh();
        message.textContent = "Отчёт сдан.";
      } catch (error) {
        message.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    };
    return;
  }
  const pending = participants.filter((person) => !person.submitted_at);
  add(content, "p", "Сдали " + (participants.length - pending.length) + " из " + participants.length);
  const roster = add(content, "ul");
  for (const person of participants) {
    let status = "Не сдан";
    if (person.submitted_at) {
      status = "Сдан " + formatDate(person.submitted_at);
      if (due && person.submitted_at.slice(0, 10) > due) status += " · после срока";
    } else if (due && due < state.today) {
      status = "Не сдан · просрочен";
    }
    if (isAdmin && !person.bot_connected) status += " · бот не запущен";
    add(roster, "li", [person.department, person.name, status].filter(Boolean).join(" · "));
  }
  if (!isAdmin) return;
  const form = add(content, "form");
  field(form, "Срок сдачи за эту неделю", "due", due ?? "", {type: "date"});
  const save = add(form, "button", "Сохранить срок и оповестить");
  const remind = add(form, "button", "Напомнить тем, кто не сдал · " + pending.length);
  remind.type = "button";
  remind.disabled = !pending.length;

  async function notify(action) {
    save.disabled = true;
    remind.disabled = true;
    message.textContent = "Отправляем уведомления…";
    try {
      const result = await api("/api/reporting", {action, week, due: form.elements.due.value});
      if (result.sent === undefined) {
        message.textContent = "Дата не изменилась.";
        return;
      }
      if (result.changed) await refresh();
      message.textContent = (result.changed ? "Срок сохранён. " : "") +
        `Отправлено: ${result.sent}. Ошибок: ${result.failed}. Без чата с ботом: ${result.unreachable}.`;
    } catch (error) {
      message.textContent = error.message;
    } finally {
      save.disabled = false;
      remind.disabled = !pending.length;
    }
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    notify("reschedule");
  };
  remind.onclick = () => notify("remind");
}

function exportPanel() {
  const role = state.user.role;
  const form = add(content, "form");
  add(form, "h2", "Выгрузка в Excel");
  add(form, "p", "За период берётся последнее обновление каждой записи в выбранных датах. Без дат выгружаются текущие статусы.");
  if (role === "ceo" || role === "admin") {
    const departments = [...new Set(state.items.map((item) => item.department).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "ru"));
    field(form, "Подразделение", "department", "", {optional: true,
      choices: [["", "Все подразделения"], ...departments.map((dept) => [dept, dept])],
    });
  }
  field(form, "Тип записей", "kind", "", {optional: true,
    choices: [["", "Все записи"], ...Object.entries(kinds)],
  });
  field(form, "Обновлены с", "start", "", {optional: true, type: "date"});
  field(form, "Обновлены по", "end", "", {optional: true, type: "date"});
  const button = add(form, "button", "Скачать Excel");
  form.onsubmit = async (event) => {
    event.preventDefault();
    button.disabled = true;
    message.textContent = "Готовим файл…";
    try {
      const file = await api("/api/export", Object.fromEntries(new FormData(form)), true);
      const url = URL.createObjectURL(file);
      form.querySelector("a")?.remove();
      const link = add(form, "a", "Открыть файл Excel");
      link.href = url;
      link.download = "weekly-pulse.xlsx";
      link.click();
      setTimeout(() => {
        if (!link.isConnected) URL.revokeObjectURL(url);
      }, 60000);
      message.textContent = "Файл готов.";
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}

function render() {
  sections.replaceChildren();
  content.replaceChildren();
  if (!state.user) {
    identity.textContent = "";
    return registration();
  }
  const {name, department, role, requested_role: requested} = state.user;
  identity.textContent = [roles[role] || "Заявка на доступ", name, department]
    .filter(Boolean).join(" · ");
  if (!role) {
    add(content, "h2", "Заявка на рассмотрении");
    add(content, "p", "Запрошенная роль: " + roles[requested] + ".");
    add(content, "button", "Проверить статус").onclick = () => {
      message.textContent = "";
      refresh().catch((error) => { message.textContent = error.message; });
    };
    return;
  }
  if (state.reporting_due && role === "manager") {
    add(content, "p", "Срок отчётности: " + formatDate(state.reporting_due));
  }
  const tabs = role === "admin"
    ? {users: "Пользователи", reporting: "Отчётность", ...kinds, archive: "Архив", export: "Экспорт"}
    : {reporting: "Отчётность", ...kinds, ...(role === "manager" ? {archive: "Архив"} : {}), export: "Экспорт"};
  if (!Object.hasOwn(tabs, section)) section = "pilot";
  for (const [kind, label] of Object.entries(tabs)) {
    const button = add(sections, "button", label);
    button.setAttribute("aria-pressed", kind === section);
    button.onclick = () => { section = kind; activeItem = undefined; message.textContent = ""; render(); };
  }
  if (section === "users") return usersPanel();
  if (section === "reporting") return reportingPanel();
  if (section === "export") return exportPanel();
  if (section === "archive") {
    add(content, "h2", "Удалённые задачи");
    if (!state.archived.length) add(content, "p", "Удалённых задач пока нет.");
    state.archived.forEach(card);
    return;
  }
  if (activeItem !== undefined) return editor(activeItem);
  if ((role === "ceo" && section === "order") || (role === "manager" && section !== "order")) {
    const labels = {task: "Новая задача", pilot: "Новый пилот", order: "Выдать поручение"};
    add(content, "button", labels[section]).onclick = () => { activeItem = {}; render(); };
  }
  let items = state.items.filter((item) => item.kind === section);
  if (section === "pilot" && items.length) {
    pilotFilters(items);
    const order = {overdue: 0, week: 1, later: 2, complete: 3};
    items = items.filter((item) => dueFilter === "all" || dueBucket(item) === dueFilter)
      .sort((a, b) => order[dueBucket(a)] - order[dueBucket(b)] || a.due.localeCompare(b.due));
  }
  if (!items.length) add(content, "p", "В этом разделе пока нет записей.");
  items.forEach(card);
}

async function refresh() {
  const next = await api("/api/state");
  if (state?.user?.role !== next.user?.role) {
    activeItem = undefined;
    if (next.user?.role === "manager") section = "reporting";
  }
  state = next;
  render();
}

if (!webApp?.initData) {
  message.textContent = "Откройте «Пульс недели» через кнопку в Telegram-боте.";
} else {
  webApp.ready();
  webApp.expand();
  message.textContent = "";
  refresh().catch((error) => { message.textContent = error.message; });
}
