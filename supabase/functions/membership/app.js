// MiLB Report memberships: Stripe Checkout, billing portal, webhook, and the paid data.
// Plain JavaScript with no packages, so the same file runs on Supabase and in the tests.
//
//   GET  /membership/status    is this account subscribed?
//   POST /membership/checkout  {plan:"monthly"|"yearly"} -> Stripe payment page
//   POST /membership/portal    -> Stripe page to change card or cancel
//   GET  /membership/content   -> short-lived links to the full data (subscribers only)
//   POST /membership/webhook   called by Stripe

export const PLANS = {
  monthly: { lookup: "milb_monthly", cents: 299, interval: "month" },
  yearly: { lookup: "milb_yearly", cents: 3000, interval: "year" },
};
// past_due keeps access while Stripe retries a failed card; Stripe then cancels it and access ends.
const ACCESS = ["active", "trialing", "past_due"];
const LINK_SECONDS = 60;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function handle(req, env) {
  const site = (env.SITE_URL || "https://milbreport.com").replace(/\/$/, "");
  const allowed = [site, site.replace("://", "://www.")];
  const origin = req.headers.get("origin");
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin",
    "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : site,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
  const send = (status, body) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });

  try {
    const route = req.method + " " + new URL(req.url).pathname.split("/").filter(Boolean).pop();
    if (route === "POST webhook") return send(200, await webhook(req, env));
    const routes = { "GET status": status, "POST checkout": checkout, "POST portal": portal, "GET content": content };
    if (!routes[route]) throw new HttpError(404, "Not found");
    const user = await getUser(req, env);
    return send(200, await routes[route]({ req, env, user, site }));
  } catch (e) {
    if (e instanceof HttpError) return send(e.status, { error: e.message });
    console.error(e);
    return send(500, { error: "Something went wrong. Please try again." });
  }
}

// ---------- routes ----------
async function status({ env, user }) {
  const m = await membership(env, user.id);
  return { active: !!m, plan: m?.plan ?? null, status: m?.status ?? null, periodEnd: m?.period_end ?? null, cancels: !!m?.cancels };
}

async function checkout({ req, env, user, site }) {
  const { plan } = await req.json().catch(() => ({}));
  const p = Object.hasOwn(PLANS, String(plan)) ? PLANS[plan] : null;
  if (!p) throw new HttpError(400, "Choose the monthly or yearly plan.");
  if (await membership(env, user.id)) throw new HttpError(409, "This account already has a subscription.");

  const prices = await stripe(env, "GET", `/v1/prices?active=true&lookup_keys[]=${p.lookup}`);
  const price = prices.data[0];
  // Refuse to charge anything other than the price shown on the site
  if (!price || price.unit_amount !== p.cents || price.currency !== "usd" || price.recurring?.interval !== p.interval || price.recurring?.interval_count !== 1) {
    throw new Error(`Stripe price "${p.lookup}" is missing or isn't ${p.cents} cents per ${p.interval}`);
  }
  const past = await rows(env, `memberships?user_id=eq.${user.id}&select=customer_id&order=updated_at.desc&limit=1`);
  const session = await stripe(env, "POST", "/v1/checkout/sessions", {
    mode: "subscription",
    "line_items[0][price]": price.id,
    "line_items[0][quantity]": 1,
    client_reference_id: user.id,
    "subscription_data[metadata][user_id]": user.id,
    ...(past[0] ? { customer: past[0].customer_id } : { customer_email: user.email }),
    success_url: `${site}/?checkout=success#account`,
    cancel_url: `${site}/#account`,
  });
  return { url: session.url };
}

async function portal({ env, user, site }) {
  const past = await rows(env, `memberships?user_id=eq.${user.id}&select=customer_id&order=updated_at.desc&limit=1`);
  if (!past[0]) throw new HttpError(404, "This account has no subscription yet.");
  const s = await stripe(env, "POST", "/v1/billing_portal/sessions", { customer: past[0].customer_id, return_url: `${site}/#account` });
  return { url: s.url };
}

async function content({ env, user }) {
  if (!(await membership(env, user.id))) throw new HttpError(402, "A subscription is needed to see this.");
  const link = async (file) => {
    const r = await supa(env, `/storage/v1/object/sign/site-data/${file}`, { method: "POST", body: JSON.stringify({ expiresIn: LINK_SECONDS }) });
    return `${env.SUPABASE_URL}/storage/v1${r.signedURL}`;
  };
  const [site, players] = await Promise.all([link("site.json"), link("players.json")]);
  return { site, players };
}

async function webhook(req, env) {
  const body = await req.text();
  if (!(await validSignature(body, req.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET))) throw new HttpError(400, "Bad signature");
  const event = JSON.parse(body);
  if (!event.type.startsWith("customer.subscription.")) return { received: true };

  // Events can arrive late or out of order, so always save what Stripe says right now
  const sub = await stripe(env, "GET", `/v1/subscriptions/${event.data.object.id}`);
  const userId = sub.metadata?.user_id;
  if (!userId) return { received: true }; // a subscription from something else on this Stripe account
  const item = sub.items?.data?.[0];
  const end = item?.current_period_end ?? sub.current_period_end;
  await supa(env, "/rest/v1/memberships?on_conflict=subscription_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      subscription_id: sub.id,
      user_id: userId,
      customer_id: typeof sub.customer === "string" ? sub.customer : sub.customer.id,
      status: sub.status,
      plan: item?.price?.recurring?.interval === "year" ? "yearly" : "monthly",
      period_end: end ? new Date(end * 1000).toISOString() : null,
      cancels: !!(sub.cancel_at_period_end || sub.cancel_at),
      updated_at: new Date().toISOString(),
    }),
  });
  return { received: true };
}

// ---------- helpers ----------
export async function validSignature(body, header, secret, now = Date.now()) {
  if (!header || !secret) return false;
  const parts = header.split(",").map((x) => x.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  if (!t || !(Math.abs(now / 1000 - Number(t)) <= 300)) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  for (const [k, sig] of parts) {
    if (k !== "v1" || !/^[0-9a-f]{64}$/.test(sig || "")) continue;
    const bytes = Uint8Array.from(sig.match(/../g), (h) => parseInt(h, 16));
    if (await crypto.subtle.verify("HMAC", key, bytes, enc.encode(`${t}.${body}`))) return true;
  }
  return false;
}

function secretKey(env) {
  if (env.SUPABASE_SECRET_KEYS) {
    const k = JSON.parse(env.SUPABASE_SECRET_KEYS);
    const v = k.default ?? Object.values(k)[0];
    if (v) return v;
  }
  return env.SUPABASE_SERVICE_ROLE_KEY;
}

async function getUser(req, env) {
  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer .+/.test(auth)) throw new HttpError(401, "Please sign in.");
  const r = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: secretKey(env), Authorization: auth } });
  if (r.status >= 500) throw new Error(`Login check failed: ${r.status}`);
  const u = r.ok ? await r.json() : null;
  if (!u?.id) throw new HttpError(401, "Please sign in again.");
  return u;
}

async function supa(env, path, init = {}) {
  const key = secretKey(env);
  const r = await fetch(env.SUPABASE_URL + path, {
    ...init,
    headers: { apikey: key, ...(key.startsWith("sb_") ? {} : { Authorization: `Bearer ${key}` }), "Content-Type": "application/json", ...init.headers },
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Supabase ${path.split("?")[0]} ${r.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}
const rows = (env, q) => supa(env, `/rest/v1/${q}`);

async function membership(env, userId) {
  const r = await rows(env, `memberships?user_id=eq.${userId}&status=in.(${ACCESS.join(",")})&order=period_end.desc.nullslast&limit=1`);
  return r[0] || null;
}

async function stripe(env, method, path, form) {
  const r = await fetch((env.STRIPE_API || "https://api.stripe.com") + path, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    body: form ? new URLSearchParams(form) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`Stripe ${path.split("?")[0]} ${r.status}: ${j.error?.message}`);
  return j;
}
