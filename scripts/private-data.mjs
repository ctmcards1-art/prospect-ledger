// Moves the full data between private Supabase storage and the build.
//   node scripts/private-data.mjs pull   before the update
//   node scripts/private-data.mjs push   after it
import fs from "node:fs/promises";
import path from "node:path";

const URL_ = (process.env.SUPABASE_URL || "").trim().replace(/\/$/, "");
const KEY = (process.env.SUPABASE_SECRET_KEY || "").trim();
const DIR = process.env.OUT_DIR || "private-data";
const PUBLIC = process.env.PUBLIC_DIR || "site/data";
const FILES = ["site.json", "players.json", "rankings-history.json", "farm-history.json", "player-ids.json", "rookie-status.json"];
if (!URL_ || !KEY) {
  console.error("Subscriptions aren't set up yet: add SUPABASE_URL and SUPABASE_SECRET_KEY under Settings > Secrets and variables > Actions. The live site was not changed.");
  process.exit(1);
}
// Catch a wrong paste early, and say what it looks like without printing it
const wrong = { sb_publishable_: "the Supabase publishable key", whsec_: "the Stripe webhook secret", sk_: "a Stripe key", rk_: "a Stripe key", pk_: "a Stripe key" };
if (!/^sb_secret_[A-Za-z0-9_-]{20,}$/.test(KEY)) {
  const kind = Object.entries(wrong).find(([p]) => KEY.startsWith(p))?.[1] || (/[•·*.…]{3}/.test(KEY) ? "a hidden key (dots instead of the real characters)" : KEY.startsWith("sb_secret_") ? "an incomplete Supabase secret key" : "something else");
  console.error(`SUPABASE_SECRET_KEY should be the Supabase secret key that starts with sb_secret_, but it looks like ${kind}. Replace it under Settings > Secrets and variables > Actions. The live site was not changed.`);
  process.exit(1);
}
const headers = { apikey: KEY };
const at = (f) => `${URL_}/storage/v1/object/site-data/${f}`;

async function pull() {
  await fs.mkdir(DIR, { recursive: true });
  const missing = [];
  for (const f of FILES) {
    const r = await fetch(at(f), { headers, cache: "no-store" });
    if (r.ok) { await fs.writeFile(path.join(DIR, f), Buffer.from(await r.arrayBuffer())); continue; }
    const msg = await r.text();
    // Storage answers a missing file with 404, or 400 carrying a 404 / not_found body
    if (r.status === 404 || (r.status === 400 && /"404"|not_found|Object not found/i.test(msg))) missing.push(f);
    else throw new Error(`Couldn't download ${f}: ${r.status} ${msg}`);
  }
  if (!missing.length) return console.log("Downloaded the private data.");
  if (missing.length < FILES.length) throw new Error(`Private storage is missing ${missing.join(", ")}. Stopping so ranking history isn't lost.`);
  // First run: move the data that used to be public into private storage
  const old = JSON.parse(await fs.readFile(path.join(PUBLIC, "site.json"), "utf8"));
  if (old.locked) throw new Error("Private storage is empty and only the free preview is left in the repo. Restore the storage files first.");
  for (const f of FILES) await fs.copyFile(path.join(PUBLIC, f), path.join(DIR, f));
  console.log("First run: starting from the data already in the repo.");
}
async function push() {
  // site.json goes last, so subscribers never get a new list with old supporting files
  for (const f of [...FILES.slice(1), FILES[0]]) {
    const body = await fs.readFile(path.join(DIR, f));
    JSON.parse(body); // never upload a broken file
    const r = await fetch(at(f), { method: "POST", headers: { ...headers, "Content-Type": "application/json", "x-upsert": "true", "Cache-Control": "no-cache" }, body });
    if (!r.ok) throw new Error(`Couldn't upload ${f}: ${r.status} ${await r.text()}`);
  }
  console.log("Uploaded the private data.");
}
await ({ pull, push }[process.argv[2]] || (() => { throw new Error("Use pull or push"); }))();
