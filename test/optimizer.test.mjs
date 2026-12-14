import test from "node:test";
import assert from "node:assert/strict";
import { optimize, scoreLineup, reserveRoles } from "../app/optimizer.js";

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

// ---- giornata calcolata come Dunkest: ogni squadra conta con la sua prima partita, riposo solo se non gioca mai
import { giornataValues } from "../app/optimizer.js";

const D = {
  games: [
    { id: "1", date: "2026-12-14", status: "STATUS_SCHEDULED", home: "CHA", away: "TOR" },
    { id: "2", date: "2026-12-16", status: "STATUS_SCHEDULED", home: "DET", away: "BKN" },
    { id: "3", date: "2026-12-16", status: "STATUS_SCHEDULED", home: "CHA", away: "LAC" },
  ],
  players: {
    det: { name: "Det Out", team: "DET", avg: 35, injury: { status: "Out" } },
    cha: { name: "Cha", team: "CHA", avg: 30 },
    lac: { name: "Lac", team: "LAC", avg: 20 },
    dal: { name: "Dal", team: "DAL", avg: 33 },
  },
  projections: {
    det: [{ gid: "2", exp: 0 }], cha: [{ gid: "1", exp: 28 }, { gid: "3", exp: 27 }], lac: [{ gid: "3", exp: 22 }],
  },
};
const GIO = { n: 21, complete: true, rounds: [
  { t: 1, date: "2026-12-14", games: [{ id: "1", counts: ["TOR", "CHA"] }] },
  { t: 2, date: "2026-12-16", games: [{ id: "2", counts: ["BKN", "DET"] }, { id: "3", counts: ["LAC"] }] },
] };
const R = [{ pid: "det", role: "G" }, { pid: "cha", role: "C" }, { pid: "lac", role: "A" }, { pid: "dal", role: "A" }];

test("un infortunato la cui squadra gioca prende 0, non la media", () => {
  const v = giornataValues(D, R, GIO, S).find(x => x.pid === "det");
  assert.equal(v.resting, false);
  assert.equal(v.value, 0);
  assert.equal(v.games[0].t, 2);
});

test("una squadra che gioca due volte conta solo la prima partita", () => {
  const v = giornataValues(D, R, GIO, S).find(x => x.pid === "cha");
  assert.equal(v.games.length, 1);
  assert.equal(v.value, 28);
  const l = giornataValues(D, R, GIO, S).find(x => x.pid === "lac");
  assert.equal(l.value, 22);
});

test("a riposo (con la media) solo chi non gioca in nessun turno", () => {
  const v = giornataValues(D, R, GIO, S).find(x => x.pid === "dal");
  assert.equal(v.resting, true);
  assert.equal(v.value, 33);
  const inc = giornataValues(D, R, { ...GIO, complete: false }, S).find(x => x.pid === "dal");
  assert.equal(inc.resting, false);
  assert.equal(inc.value, 0);
});
