// Weekly Pulse — Cloudflare Worker spike.
// Worker: API Mini App + Telegram webhook + static assets. D1 хранит данные.
// Это первый этап: авторизация, /api/state, регистрация и /start.
// Полный перенос items/reporting/comments/calendar — следующими коммитами.

const APP_VERSION = "2026-12-08-spike";
const DAY = 86_400_000;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/tg" && request.method === "POST") {
        return await handleWebhook(request, env, ctx);
      }
      if (url.pathname === "/setup") {
        return await handleSetup(request, url, env);
      }
      if (url.pathname === "/health") {
        return json({ ok: true, v: APP_VERSION, now: Date.now() });
      }
      if (url.pathname.startsWith("/api/")) {
        return await handleApi(request, url, env);
      }
      if (env.ASSETS) {
        try {
          return await env.ASSETS.fetch(request);
        } catch (error) {
          console.warn("assets failed", url.pathname, error && error.message);
        }
      }
      return new Response("not found", { status: 404 });
    } catch (error) {
      console.error(error && error.stack || error);
      return json({ ok: false, error: "internal" }, 500);
    }
  },

  async scheduled() {
    // Напоминания и дедлайны перенесём сюда на этапе cron.
  },
};

/* ── helpers ── */

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const esc = (value) =>
  String(value ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[char]));

const clip = (value, limit) => String(value ?? "").trim().slice(0, limit);

function adminIds(env) {
  return String(env.ADMIN_IDS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

async function sha256hex(text) {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function webhookSecret(env) {
  return (await sha256hex("pulse:" + env.BOT_TOKEN)).slice(0, 40);
}

/* ── auth ── */

async function verifyInitData(initData, botToken) {
  if (!initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const check = [...params.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const encoder = new TextEncoder();
  const first = await crypto.subtle.importKey("raw", encoder.encode("WebAppData"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const secret = await crypto.subtle.sign("HMAC", first, encoder.encode(botToken));
  const second = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", second, encoder.encode(check));
  const hex = [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (hex !== hash) return null;
  const authDate = Number(params.get("auth_date") || 0) * 1000;
  if (!authDate || authDate - Date.now() > 60_000 || Date.now() - authDate > DAY) return null;
  try {
    return JSON.parse(params.get("user") || "null");
  } catch {
    return null;
  }
}

/* ── dates ── */

function moscowDay(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function weekStart(now = new Date()) {
  const start = new Date(`${moscowDay(now)}T00:00:00Z`);
  const offset = (start.getUTCDay() + 6) % 7;
  start.setUTCDate(start.getUTCDate() - offset);
  return start.toISOString().slice(0, 10);
}

/* ── users and state ── */

async function ensureUser(env, tgUser) {
  const id = String(tgUser.id);
  const isAdmin = adminIds(env).includes(id);
  const name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(" ") ||
    tgUser.username || "Участник";
  let user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
  if (!user) {
    await env.DB
      .prepare("INSERT INTO users(id, name, department, requested_role, role) VALUES(?, ?, ?, ?, ?)")
      .bind(id, name, isAdmin ? "Администрация" : "Не указано", isAdmin ? "admin" : "manager", isAdmin ? "admin" : null)
      .run();
  } else if (isAdmin && user.role !== "admin") {
    await env.DB.prepare("UPDATE users SET role = 'admin', requested_role = 'admin' WHERE id = ?").bind(id).run();
  }
  return env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
}

async function buildState(env, tgUser) {
  const user = await ensureUser(env, tgUser);
  if (!user || !user.role) {
    return { user, items: [], managers: [] };
  }
  const week = weekStart();
  const managerRows = user.role === "ceo" || user.role === "admin"
    ? (await env.DB.prepare("SELECT * FROM users WHERE role = 'manager' ORDER BY department, name").all()).results || []
    : [];
  const reporting = {
    week,
    due: null,
    participants: (user.role === "manager" ? [user] : managerRows).map((person) => ({
      ...person,
      submitted_at: null,
      notes: null,
      draft: null,
      bot_connected: false,
    })),
  };
  const result = {
    user,
    items: [],
    archived: [],
    managers: user.role === "ceo" ? managerRows : [],
    reporting_due: null,
    reporting,
    today: moscowDay(),
  };
  if (user.role === "admin") {
    result.users = (await env.DB.prepare("SELECT * FROM users ORDER BY department, name").all()).results || [];
  }
  return result;
}

/* ── Mini App API ── */

async function handleApi(request, url, env) {
  const initData = request.headers.get("x-telegram-init-data") || request.headers.get("x-init-data");
  const tgUser = await verifyInitData(initData, env.BOT_TOKEN);
  if (!tgUser || !tgUser.id) return json({ ok: false, error: "unauthorized" }, 401);

  const path = url.pathname.replace("/api/", "");
  const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};

  if (path === "state" && request.method === "GET") {
    return json(await buildState(env, tgUser));
  }
  if (path === "register" && request.method === "POST") {
    const user = await ensureUser(env, tgUser);
    const name = clip(body.name, 80);
    const department = clip(body.department, 120);
    const role = ["manager", "ceo"].includes(body.role) ? body.role : "manager";
    if (name.length < 2) return json({ ok: false, error: "Напишите имя" }, 400);
    if (department.length < 2) return json({ ok: false, error: "Укажите отдел" }, 400);
    if (adminIds(env).includes(String(tgUser.id))) {
      await env.DB.prepare("UPDATE users SET name = ?, department = ? WHERE id = ?").bind(name, department, user.id).run();
    } else {
      await env.DB.prepare("UPDATE users SET name = ?, department = ?, requested_role = ?, role = NULL WHERE id = ?")
        .bind(name, department, role, user.id).run();
    }
    return json(await buildState(env, tgUser));
  }
  return json({ ok: false, error: "not_implemented" }, 501);
}

/* ── Telegram webhook ── */

async function handleWebhook(request, env, ctx) {
  const secret = await webhookSecret(env);
  if (request.headers.get("x-telegram-bot-api-secret-token") !== secret) {
    return new Response("forbidden", { status: 403 });
  }
  const update = await request.json().catch(() => null);
  const origin = env.WEBAPP_URL || new URL(request.url).origin;
  if (update) ctx.waitUntil(processUpdate(update, env, origin).catch((error) => console.error(error && error.stack || error)));
  return new Response("ok");
}

async function telegram(env, method, payload) {
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!data.ok) console.warn(method, JSON.stringify(data));
  return data;
}

async function send(env, chatId, text, buttons) {
  return telegram(env, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
  });
}

function appButton(origin, text, screen = "") {
  return { text, web_app: { url: origin + (screen ? `/?s=${screen}` : "/") } };
}

function startKeyboard(origin, role) {
  const rows = [[appButton(origin, "📊 Открыть Пульс недели")]];
  if (role === "ceo" || role === "admin") {
    rows.push([appButton(origin, "📈 Дашборд", "dashboard"), appButton(origin, "🎯 Пилоты", "pilots")]);
  } else {
    rows.push([appButton(origin, "✍️ Сдать отчёт", "report"), appButton(origin, "🎯 Пилоты", "pilots")]);
  }
  rows.push([appButton(origin, "📌 Задачи", "tasks"), appButton(origin, "📋 Поручения", "orders")]);
  rows.push([appButton(origin, "📅 Календарь", "subscribe")]);
  return { inline_keyboard: rows };
}

async function processUpdate(update, env, origin) {
  const message = update.message;
  if (!message || !message.from || message.chat.type !== "private") return;
  const user = await ensureUser(env, message.from);
  const text = String(message.text || "").trim();
  const command = text.split(/[\s@]/)[0].toLowerCase();
  if (command === "/start" || command === "/menu") {
    await telegram(env, "setChatMenuButton", {
      chat_id: user.id,
      menu_button: { type: "web_app", text: "Пульс недели", web_app: { url: origin } },
    });
    await send(env, user.id,
      `👋 <b>Привет, ${esc(user.name)}!</b>\n\n` +
      "Это «Пульс недели» — 3 результата и 3 задачи на неделю.\n" +
      "Выберите раздел — приложение откроется сразу в нужном месте.",
      startKeyboard(origin, user.role).inline_keyboard);
    return;
  }
  if (command === "/myid") {
    await send(env, user.id, `Ваш Telegram ID: <code>${user.id}</code>\nРоль: ${user.role || "ожидает подтверждения"}`);
  }
}

async function handleSetup(request, url, env) {
  const key = url.searchParams.get("key") || "";
  if (!env.SETUP_KEY || key !== env.SETUP_KEY) return new Response("forbidden", { status: 403 });
  const origin = new URL(request.url).origin;
  const secret = await webhookSecret(env);
  const result = await telegram(env, "setWebhook", {
    url: origin + "/tg",
    secret_token: secret,
    allowed_updates: ["message", "callback_query"],
  });
  return json({ ok: !!result.ok, origin, telegram: result.description || "ok" });
}

export const internals = { verifyInitData, weekStart, moscowDay, webhookSecret };
