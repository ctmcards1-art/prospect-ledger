// Writes the free preview the public site uses, and removes the full data files from the public folder.
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const FREE_RANKS = 10; // ranked players visitors can see
export const FREE_MOVES = 5;  // latest transactions visitors can see

export function preview(d) {
  const rankings = d.rankings.filter((r) => r.rank <= FREE_RANKS);
  const ids = new Set(rankings.map((r) => String(r.id)));
  return {
    locked: true,
    updated: d.updated, season: d.season, rankMode: d.rankMode, formula: d.formula,
    totals: { ranked: d.rankings.length, moves: d.transactions.length },
    freeRanks: FREE_RANKS,
    rankings,
    players: Object.fromEntries(Object.entries(d.players).filter(([id]) => ids.has(id))),
    latestMoves: d.transactions.slice(0, FREE_MOVES),
    transactions: d.transactions.filter((t) => ids.has(String(t.playerId))),
    farm: (d.farm || []).map((f) => ({ ...f, players: f.players.slice(0, 1) })),
    teams: Object.fromEntries(Object.entries(d.teams || {}).map(([k, t]) => [k, { ...t, size: t.list.length, list: t.list.slice(0, 1) }])),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const DIR = process.env.OUT_DIR || "private-data", PUBLIC = process.env.PUBLIC_DIR || "site/data";
  const full = JSON.parse(await fs.readFile(path.join(DIR, "site.json"), "utf8"));
  await fs.rm(PUBLIC, { recursive: true, force: true });
  await fs.mkdir(PUBLIC, { recursive: true });
  await fs.writeFile(path.join(PUBLIC, "site.json"), JSON.stringify(preview(full)));
  console.log(`Free preview written: top ${FREE_RANKS} of ${full.rankings.length}.`);
}
