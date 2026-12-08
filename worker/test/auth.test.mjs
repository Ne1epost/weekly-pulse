import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { internals } from "../src/index.js";

const TOKEN = "123:test";

function initData(id, authDate = Math.floor(Date.now() / 1000)) {
  const fields = {
    auth_date: String(authDate),
    user: JSON.stringify({ id, first_name: "Test" }),
  };
  const check = Object.keys(fields).sort().map((key) => `${key}=${fields[key]}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(TOKEN).digest();
  const hash = crypto.createHmac("sha256", secret).update(check).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

test("verifyInitData принимает валидную подпись", async () => {
  const user = await internals.verifyInitData(initData(212724368), TOKEN);
  assert.equal(user.id, 212724368);
});

test("verifyInitData отклоняет подделку", async () => {
  const data = initData(212724368).replace(/hash=[0-9a-f]+/, "hash=" + "0".repeat(64));
  assert.equal(await internals.verifyInitData(data, TOKEN), null);
});

test("verifyInitData отклоняет старую подпись", async () => {
  const data = initData(212724368, Math.floor(Date.now() / 1000) - 2 * 86400);
  assert.equal(await internals.verifyInitData(data, TOKEN), null);
});

test("weekStart начинает неделю с понедельника по Москве", () => {
  assert.equal(internals.weekStart(new Date("2026-12-08T12:00:00+03:00")), "2026-12-07");
  assert.equal(internals.weekStart(new Date("2026-12-13T23:30:00+03:00")), "2026-12-07");
  assert.equal(internals.weekStart(new Date("2026-12-14T00:30:00+03:00")), "2026-12-14");
});
