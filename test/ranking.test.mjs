import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { scorePlayer, mlbPart } from "../scripts/update.mjs";
const cfg = JSON.parse(await fs.readFile(new URL("../ranking-config.json", import.meta.url), "utf8"));
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.011, `${msg || ""} expected ${b}, got ${a}`);
const hit = (level, pa, x = {}) => ({ group: "hitting", level, line: { pa, ab: Math.round(pa * 0.88), obp: ".350", slg: ".450", kPct: 22, bbPct: 10, ...x } });
const pit = (level, ip, x = {}) => ({ group: "pitching", level, line: { ip, era: "3.00", kPct: 30, bbPct: 9, ...x } });
const player = (byLevel, x = {}) => ({ pos: "SS", age: 21, byLevel, total: byLevel[0].line, ...x });

test("a short stint at the top level earns only part of the credit", () => {
  const at = (pa) => scorePlayer(player([hit("AA", 400), hit("AAA", pa)]), null, cfg).score;
  const step = 0.6 + (24 - 22.5) * 0.7;
  near(at(100) - at(50), step / 2);
  near(at(100) - at(29), step * 0.71);
  near(at(300), at(100));
  const inn = (ip) => scorePlayer(player([pit("AA", "80.0"), pit("AAA", ip)], { pos: "P" }), null, cfg).score;
  near(inn("25.0") - inn("9.1"), step * (1 - 9.3333 / 25));
});
test("rookie ball has no level below it", () => {
  near(scorePlayer(player([hit("ROK", 40)], { age: 19.5 }), null, cfg).score, (0.05 * 8) * 0.1);
});
test("a poor MLB showing costs a hitter", () => {
  near(mlbPart({ pa: 139, obp: ".281", slg: ".291", kPct: 15.1, bbPct: 7.9 }, false, cfg).pts, -1.30);
  near(mlbPart({ pa: 93, obp: ".293", slg: ".393", kPct: 20.4, bbPct: 7.5 }, false, cfg).pts, -0.23);
});
test("a good MLB showing adds at most the limit, a bad one has no limit", () => {
  assert.equal(mlbPart({ pa: 42, obp: ".500", slg: ".581", kPct: 11.9, bbPct: 26.2 }, false, cfg).pts, 1);
  assert.ok(mlbPart({ pa: 150, obp: ".200", slg: ".200", kPct: 40, bbPct: 2 }, false, cfg).pts < -4);
});
test("pitchers are judged on MLB innings, even with no outs recorded", () => {
  near(mlbPart({ ip: "35.2", outs: 107, er: 15, kPct: 21.9, bbPct: 6.2 }, true, cfg).pts, 0.33);
  assert.ok(mlbPart({ ip: "0.0", outs: 0, er: 4, kPct: 0, bbPct: 50 }, true, cfg).pts < 0);
});
test("MLB play changes the score and shows in the breakdown", () => {
  const p = player([hit("AAA", 400)]);
  const base = scorePlayer(p, null, cfg);
  const with_ = scorePlayer(p, null, cfg, { pa: 139, obp: ".281", slg: ".291", kPct: 15.1, bbPct: 7.9 });
  near(with_.score, base.score - 1.30);
  assert.match(with_.detail, /MLB \u22121\.30/);
  assert.doesNotMatch(base.detail, /MLB/);
  assert.equal(scorePlayer(p, null, cfg, null).score, base.score);
});
