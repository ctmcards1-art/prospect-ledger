import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { startFake } from "./fake.mjs";
import { preview } from "../scripts/build-preview.mjs";
const run = promisify(execFile);

const setup = async (t) => {
  const f = await startFake(); t.after(f.close);
  f.db.files["site.json"] = Buffer.from('{"secret":1}'); f.db.files["players.json"] = Buffer.from("{}");
  const join = async (email) => (await (await fetch(f.base + "/auth/v1/signup", { method: "POST", body: JSON.stringify({ email, password: "password1" }) })).json()).access_token;
  const api = async (tok, method, p, body) => { const r = await fetch(`${f.base}/functions/v1/membership/${p}`, { method, headers: tok ? { authorization: "Bearer " + tok } : {}, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  return { f, join, api };
};

test("paid data needs a login and a subscription", async (t) => {
  const { f, join, api } = await setup(t);
  assert.equal((await api(null, "GET", "content")).status, 401);
  assert.equal((await api("fake", "GET", "content")).status, 401);
  const a = await join("a@x.com"), b = await join("b@x.com");
  assert.equal((await api(a, "GET", "content")).status, 402);
  const c = await api(a, "POST", "checkout", { plan: "yearly" });
  assert.equal(c.status, 200);
  assert.equal(f.db.sessions[0]["line_items[0][price]"], "price_milb_yearly");
  assert.equal((await api(a, "GET", "content")).status, 402, "starting checkout isn't paying");
  await f.pay(f.db.sessions[0]);
  const s = await api(a, "GET", "status");
  assert.equal(s.active, true); assert.equal(s.plan, "yearly");
  const links = await api(a, "GET", "content");
  assert.deepEqual(await (await fetch(links.site)).json(), { secret: 1 });
  assert.equal((await api(b, "GET", "content")).status, 402, "one person's payment doesn't unlock another account");
  assert.equal((await api(a, "POST", "checkout", { plan: "monthly" })).status, 409, "no double charge");
  assert.match((await api(a, "POST", "portal")).url, /portal/);
});

test("access follows the subscription's status", async (t) => {
  const { f, join, api } = await setup(t);
  const a = await join("a@x.com");
  await api(a, "POST", "checkout", { plan: "monthly" }); await f.pay(f.db.sessions[0]);
  const sub = Object.values(f.db.subs)[0];
  for (const [status, ok] of [["past_due", true], ["unpaid", false], ["active", true], ["incomplete", false], ["canceled", false]]) {
    sub.status = status; await f.hook(sub.id);
    assert.equal((await api(a, "GET", "status")).active, ok, status);
  }
  // A late "active" event can't bring back a canceled subscription
  await f.hook(sub.id, { data: { id: sub.id, status: "active" } });
  assert.equal((await api(a, "GET", "status")).active, false);
  // Resubscribing reuses the same Stripe customer
  await api(a, "POST", "checkout", { plan: "monthly" });
  assert.equal(f.db.sessions[1].customer, "cus_cs_0");
});

test("fake or old Stripe messages are refused", async (t) => {
  const { f } = await setup(t);
  f.db.subs.s1 = { id: "s1", status: "active", customer: "c", metadata: { user_id: "u" }, items: { data: [] } };
  assert.equal((await f.hook("s1", { secret: "wrong" })).status, 400);
  assert.equal((await f.hook("s1", { age: 1000 })).status, 400);
  assert.equal((await fetch(f.base + "/functions/v1/membership/webhook", { method: "POST", body: "{}" })).status, 400);
  assert.equal(f.db.members.length, 0);
});

test("won't charge a price that differs from the site", async (t) => {
  const { f, join, api } = await setup(t);
  const a = await join("a@x.com");
  assert.equal((await api(a, "POST", "checkout", { plan: "constructor" })).status, 400);
  f.db.prices.milb_monthly = 999;
  assert.equal((await api(a, "POST", "checkout", { plan: "monthly" })).status, 500);
  assert.equal(f.db.sessions.length, 0);
});

test("the site shows the same prices the server charges", async () => {
  const html = await fs.readFile("site/index.html", "utf8");
  assert.match(html, /yearly:\["\$30 \/ year"/); assert.match(html, /monthly:\["\$2\.99 \/ month"/);
});

test("the free preview holds nothing past the top 10", () => {
  const rankings = Array.from({ length: 150 }, (_, i) => ({ rank: i + 1, id: i + 1, name: "P" + (i + 1) }));
  const p = preview({ rankings, players: Object.fromEntries(rankings.map((r) => [r.id, r])), transactions: rankings.map((r) => ({ playerId: r.id })), farm: [{ count: 9, players: rankings.slice(20, 29) }], teams: { X: { list: rankings.slice(20, 40) } } });
  assert.equal(p.rankings.length, 10); assert.equal(Object.keys(p.players).length, 10);
  assert.equal(p.latestMoves.length, 5); assert.equal(p.totals.ranked, 150);
  assert.equal(p.farm[0].players.length, 1); assert.equal(p.teams.X.list.length, 1); assert.equal(p.teams.X.size, 20);
});

test("data moves to private storage once, then round-trips", async (t) => {
  const f = await startFake(); t.after(f.close);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "milb-"));
  const env = { ...process.env, SUPABASE_URL: f.base, SUPABASE_SECRET_KEY: " sb_secret_test_1234567890_abcdef\n", OUT_DIR: dir + "/priv", PUBLIC_DIR: dir + "/pub" };
  const go = (...a) => run(process.execPath, a, { env });
  await fs.mkdir(dir + "/pub");
  await assert.rejects(run(process.execPath, ["scripts/private-data.mjs", "pull"], { env: { ...env, SUPABASE_SECRET_KEY: "whsec_abc" } }), /Stripe webhook secret/);
  const full = { rankings: [{ rank: 1, id: 1 }, { rank: 11, id: 11 }], players: {}, transactions: [], farm: [], teams: {} };
  for (const n of ["site", "players", "rankings-history", "farm-history", "player-ids", "rookie-status"]) await fs.writeFile(`${dir}/pub/${n}.json`, JSON.stringify(n === "site" ? full : [n]));
  await go("scripts/private-data.mjs", "pull"); await go("scripts/private-data.mjs", "push"); await go("scripts/build-preview.mjs");
  assert.deepEqual(await fs.readdir(dir + "/pub"), ["site.json"]);
  await fs.rm(dir + "/priv", { recursive: true });
  await go("scripts/private-data.mjs", "pull");
  assert.deepEqual(JSON.parse(await fs.readFile(dir + "/priv/site.json")), full);
  delete f.db.files["rankings-history.json"];
  await assert.rejects(go("scripts/private-data.mjs", "pull"), /missing rankings-history/);
  f.db.files = {};
  await assert.rejects(go("scripts/private-data.mjs", "pull"), /only the free preview/);
});
