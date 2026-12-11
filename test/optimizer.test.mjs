import test from "node:test";
import assert from "node:assert/strict";
import { optimize, scoreLineup } from "../app/optimizer.js";

const S = { captainMult: 2, sixthMult: 1, benchMult: 0.5, benchSize: 4, restAverage: true,
            formations: ["1-2-2", "1-3-1", "2-1-2", "2-2-1", "3-1-1"] };
const P = (pid, role, value, extra = {}) => ({ pid, role, value, name: pid, played: false, resting: false, games: [], ...extra });

const roster = [
  P("g1", "G", 40), P("g2", "G", 35), P("g3", "G", 20), P("g4", "G", 5),
  P("a1", "A", 45), P("a2", "A", 30), P("a3", "A", 28), P("a4", "A", 2),
  P("c1", "C", 38), P("c2", "C", 10), P("c3", "C", 1),
];

test("rispetta il modulo e sceglie il capitano migliore", () => {
  const [best] = optimize(roster, S);
  const [g, a, c] = best.formation.split("-").map(Number);
  assert.equal(best.starters.filter(v => v.role === "G").length, g);
  assert.equal(best.starters.filter(v => v.role === "A").length, a);
  assert.equal(best.starters.filter(v => v.role === "C").length, c);
  assert.equal(best.captain.pid, "a1");
  assert.equal(best.bench.length, 4);
  // 6° uomo = migliore escluso dal quintetto
  const rest = roster.filter(v => !best.starters.includes(v)).sort((x, y) => y.value - x.value);
  assert.equal(best.sixth.pid, rest[0].pid);
});

test("il totale coincide con scoreLineup", () => {
  const [best] = optimize(roster, S);
  const lineup = { starters: best.starters.map(v => v.pid), sixth: best.sixth.pid, bench: best.bench.map(v => v.pid), captain: best.captain.pid };
  assert.equal(best.total, scoreLineup(roster, S, lineup));
});

test("un panchinaro che ha già giocato non può diventare titolare", () => {
  const vals = roster.map(v => (v.pid === "a1" ? { ...v, played: true } : v));
  const lineup = { starters: ["g1", "g2", "a2", "a3", "c1"], sixth: "g3", bench: ["a1", "c2", "g4", "a4"], captain: "g1" };
  const [best] = optimize(vals, S, lineup);
  assert.ok(!best.starters.some(v => v.pid === "a1"));
  assert.notEqual(best.sixth.pid, "a1");
});

test("un titolare che ha giocato resta titolare o scende in panchina, mai in tribuna", () => {
  const vals = roster.map(v => (v.pid === "c1" ? { ...v, played: true, value: 3 } : v));
  const lineup = { starters: ["g1", "g2", "a1", "a2", "c1"], sixth: "a3", bench: ["g3", "c2", "g4", "a4"], captain: "a1" };
  const [best] = optimize(vals, S, lineup);
  const inStart = best.starters.some(v => v.pid === "c1");
  const inBench = best.bench.some(v => v.pid === "c1");
  assert.ok(inStart || inBench);
});

test("il capitano può passare solo a chi non ha ancora giocato", () => {
  const vals = roster.map(v => (v.pid === "a1" ? { ...v, played: true } : v));
  const lineup = { starters: ["g1", "g2", "a1", "a2", "c1"], sixth: "a3", bench: ["g3", "c2", "g4", "a4"], captain: "g1" };
  const [best] = optimize(vals, S, lineup);
  assert.notEqual(best.captain.pid, "a1");
});

test("un giocatore a riposo non può essere capitano", () => {
  const vals = roster.map(v => (v.pid === "a1" ? { ...v, resting: true, value: 60 } : v));
  const [best] = optimize(vals, S);
  assert.notEqual(best.captain.pid, "a1");
});
