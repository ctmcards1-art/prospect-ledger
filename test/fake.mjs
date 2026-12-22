// A stand-in for Supabase and Stripe, used only by the tests.
import http from "node:http";
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { handle } from "../supabase/functions/membership/app.js";

export async function startFake({ siteDir, port = 0 } = {}) {
  const db = { users: [], members: [], files: {}, subs: {}, sessions: [], prices: { milb_monthly: 299, milb_yearly: 3000 }, serverErrors: 0 };
  let base, env;
  const server = http.createServer(async (q, s) => {
    const chunks = []; for await (const c of q) chunks.push(c);
    const raw = Buffer.concat(chunks), u = new URL(q.url, base), p = u.pathname;
    const send = (code, body, type = "application/json") => {
      s.writeHead(code, { "Content-Type": type, "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" });
      s.end(Buffer.isBuffer(body) || typeof body === "string" ? body : JSON.stringify(body));
    };
    const json = () => JSON.parse(raw.toString() || "{}");
    const login = (user) => { user.token = "tok-" + randomUUID(); return { access_token: user.token, refresh_token: "ref-" + user.id, expires_in: 3600, user: { id: user.id, email: user.email } }; };
    const admin = /^sb_secret_test/.test(q.headers.apikey || "");
    try {
      if (p.startsWith("/functions/v1/membership/")) {
        const r = await handle(new Request(base + q.url, { method: q.method, headers: q.headers, body: ["GET", "HEAD", "OPTIONS"].includes(q.method) ? undefined : raw }), env);
        if (r.status >= 500) db.serverErrors++;
        s.writeHead(r.status, Object.fromEntries(r.headers)); return s.end(Buffer.from(await r.arrayBuffer()));
      }
      if (q.method === "OPTIONS") return send(204, "");
      // --- logins
      if (p === "/auth/v1/signup") { const b = json(); if (db.users.some((x) => x.email === b.email)) return send(422, { error_code: "user_already_exists", msg: "User already registered" }); const user = { id: randomUUID(), ...b }; db.users.push(user); return send(200, login(user)); }
      if (p === "/auth/v1/token") { const b = json(); const user = u.searchParams.get("grant_type") === "password" ? db.users.find((x) => x.email === b.email && x.password === b.password) : db.users.find((x) => "ref-" + x.id === b.refresh_token); return user ? send(200, login(user)) : send(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" }); }
      if (p === "/auth/v1/recover") return send(200, {});
      if (p === "/auth/v1/logout") return send(204, "");
      if (p === "/auth/v1/user") { const user = db.users.find((x) => x.token && "Bearer " + x.token === q.headers.authorization); if (!user) return send(403, { msg: "bad token" }); if (q.method === "PUT") user.password = json().password; return send(200, { id: user.id, email: user.email }); }
      // --- database
      if (p === "/rest/v1/memberships") {
        if (!admin) return send(401, { message: "denied" });
        if (q.method === "POST") { const b = json(); db.members = db.members.filter((m) => m.subscription_id !== b.subscription_id).concat(b); return send(201, ""); }
        const st = u.searchParams.get("status")?.match(/\((.*)\)/)[1].split(",");
        return send(200, db.members.filter((m) => "eq." + m.user_id === u.searchParams.get("user_id") && (!st || st.includes(m.status))));
      }
      // --- file storage
      const f = p.match(/^\/storage\/v1\/object\/(sign\/)?site-data\/(.+)$/);
      if (f) {
        if (f[1] && q.method === "GET") return u.searchParams.get("token") === "ok" ? send(200, db.files[f[2]]) : send(400, {});
        if (!admin) return send(400, { statusCode: "403", message: "denied" });
        if (f[1]) return send(200, { signedURL: `/object/sign/site-data/${f[2]}?token=ok` });
        if (q.method === "POST") { db.files[f[2]] = raw; return send(200, {}); }
        return db.files[f[2]] ? send(200, db.files[f[2]]) : send(400, { statusCode: "404", error: "not_found", message: "Object not found" });
      }
      // --- Stripe
      if (p === "/v1/prices") { const k = u.searchParams.get("lookup_keys[]"); return send(200, { data: db.prices[k] ? [{ id: "price_" + k, unit_amount: db.prices[k], currency: "usd", recurring: { interval: k === "milb_yearly" ? "year" : "month", interval_count: 1 } }] : [] }); }
      if (p === "/v1/checkout/sessions") { const b = Object.fromEntries(new URLSearchParams(raw.toString())); const id = "cs_" + db.sessions.length; db.sessions.push({ id, ...b }); return send(200, { id, url: `${base}/pay/${id}` }); }
      if (p === "/v1/billing_portal/sessions") return send(200, { url: base + "/portal" });
      if (p.startsWith("/v1/subscriptions/")) return send(200, db.subs[p.split("/").pop()]);
      if (p.startsWith("/pay/")) { const c = db.sessions.find((x) => x.id === p.slice(5)); await fake.pay(c); s.writeHead(302, { Location: c.success_url }); return s.end(); }
      if (p === "/portal") return send(200, "<h1>portal</h1>", "text/html");
      // --- the website
      if (siteDir) {
        const file = p === "/" ? "/index.html" : p;
        let body = await readFile(siteDir + file);
        if (file === "/index.html") body = body.toString().replace(/const SUPABASE_URL = "[^"]*"/, `const SUPABASE_URL = "${base}"`).replace(/const SUPABASE_KEY = "[^"]*"/, 'const SUPABASE_KEY = "sb_publishable_test"');
        return send(200, body, file.endsWith(".html") ? "text/html" : file.endsWith(".svg") ? "image/svg+xml" : "application/json");
      }
      send(404, {});
    } catch (e) { if (e.code !== "ENOENT") console.error("fake", p, e.message); send(404, {}); }
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  env = { SITE_URL: base, SUPABASE_URL: base, SUPABASE_SECRET_KEYS: '{"default":"sb_secret_test"}', STRIPE_API: base, STRIPE_SECRET_KEY: "sk_test", STRIPE_WEBHOOK_SECRET: "whsec_test" };
  const fake = {
    db, base, env, close: () => server.close(),
    async hook(id, { secret = "whsec_test", age = 0, data } = {}) {
      const body = JSON.stringify({ type: "customer.subscription.updated", data: { object: data || { id } } });
      const t = Math.floor(Date.now() / 1000) - age;
      const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
      return fetch(base + "/functions/v1/membership/webhook", { method: "POST", body, headers: { "stripe-signature": `t=${t},v1=${v1}` } });
    },
    async pay(c) {
      const id = "sub_" + c.id;
      db.subs[id] = { id, status: "active", customer: c.customer || "cus_" + c.id, metadata: { user_id: c["subscription_data[metadata][user_id]"] }, cancel_at_period_end: false, items: { data: [{ current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400, price: { recurring: { interval: c["line_items[0][price]"].includes("yearly") ? "year" : "month" } } }] } };
      return fake.hook(id);
    },
  };
  return fake;
}
