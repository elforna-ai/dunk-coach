import test from "node:test";
import assert from "node:assert/strict";
import { giornataValues, optimize, scoreLineup, reserveRoles, turnPlan } from "../app/optimizer.js";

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

test("i 10 schierati sono sempre 4 guardie, 4 ali e 2 centri", () => {
  // rosa sbilanciata: tante guardie forti, che non devono finire tutte in panchina
  const vals = [
    P("g1", "G", 50), P("g2", "G", 48), P("g3", "G", 46), P("g4", "G", 44), P("g5", "G", 42), P("g6", "G", 40),
    P("a1", "A", 30), P("a2", "A", 20), P("a3", "A", 15), P("a4", "A", 10), P("a5", "A", 5),
    P("c1", "C", 30), P("c2", "C", 20), P("c3", "C", 10),
  ];
  for (const r of optimize(vals, S)) {
    const ten = [...r.starters, r.sixth, ...r.bench];
    const count = x => ten.filter(v => v.role === x).length;
    assert.deepEqual([count("G"), count("A"), count("C")], [4, 4, 2], r.formation);
    const q = reserveRoles(r.formation);
    const res = [r.sixth, ...r.bench];
    assert.equal(res.filter(v => v.role === "G").length, q.G, r.formation);
    assert.ok(!r.tribune.some(v => ten.includes(v)));
  }
});

test("con 1-3-1 le riserve sono 3 guardie, 1 ala e 1 centro", () => {
  assert.deepEqual(reserveRoles("1-3-1"), { G: 3, A: 1, C: 1 });
  assert.deepEqual(reserveRoles("1-2-2"), { G: 3, A: 2, C: 0 });
});

test("doppia partita nella giornata: conta solo la prima", () => {
  const data = {
    games: [
      { id: "g1", date: "2026-12-14", status: "STATUS_SCHEDULED", home: "CHA", away: "TOR" },
      { id: "g2", date: "2026-12-16", status: "STATUS_SCHEDULED", home: "CHA", away: "LAC" },
    ],
    players: { p1: { name: "Uno", team: "CHA", avg: 30 }, p2: { name: "Due", team: "DET", avg: 40 } },
    projections: { p1: [{ gid: "g1", exp: 25 }, { gid: "g2", exp: 27 }] },
  };
  const [a, b] = giornataValues(data, [{ pid: "p1", role: "G" }, { pid: "p2", role: "G" }],
    ["2026-12-16", "2026-12-14"], { restAverage: true });
  assert.equal(a.value, 25);
  assert.equal(a.games.filter(g => g.extra).length, 1);
  assert.equal(a.resting, false);
  assert.equal(b.resting, true);   // DET non gioca nella giornata: media
  assert.equal(b.value, 40);
});

test("piano tra i turni: cambio con chi gioca dopo e capitano di riserva", () => {
  const T = ["d1", "d2"];
  const V = (pid, role, value, d) => ({ pid, role, value, name: pid, played: false, resting: false, games: [{ date: d }] });
  const best = {
    starters: [V("g1", "G", 30, "d1"), V("a1", "A", 40, "d1"), V("a2", "A", 25, "d2"), V("c1", "C", 28, "d2"), V("c2", "C", 20, "d1")],
    bench: [V("g2", "G", 22, "d1"), V("c3", "C", 24, "d2"), V("a3", "A", 18, "d2")],
    tribune: [], sixth: null,
  };
  best.captain = best.starters[1];
  const p = turnPlan(best, T);
  assert.deepEqual(p.moves.map(m => [m.out.pid, m.in.pid, m.below]), [["a1", "a3", 18], ["c2", "c3", 24]]);
  assert.equal(p.captain.to.pid, "c1");
  assert.equal(p.captain.below, 28);
});
