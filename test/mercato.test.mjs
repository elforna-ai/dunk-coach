import test from "node:test";
import assert from "node:assert/strict";
import { coachCoef, coachValue, squadScore, planTrades, marketWeeks, G_SETTINGS } from "../app/mercato.js";
import { optimize } from "../app/optimizer.js";

const ROLES = ["G", "G", "G", "G", "A", "A", "A", "A", "C", "C"];
// lega finta: una giornata, ogni giocatore ha un valore fisso e un prezzo
function world(list) {
  const d = { players: {}, projections: {}, credits: {}, coaches: {}, calendar: [{ week: 1, turns: ["2027-01-01"] }], games: [] };
  const teams = [...new Set(list.map(p => p.team))];
  teams.forEach(t => d.games.push({ id: "g" + t, date: "2027-01-01", utc: "2027-01-02T00:00Z", status: "STATUS_SCHEDULED", home: t, away: "X" + t }));
  for (const p of list) {
    d.players[p.id] = { name: p.id, team: p.team, gp: 20, avg: p.v };
    d.projections[p.id] = [{ gid: "g" + p.team, exp: p.v }];
    d.credits[p.id] = { cr: p.cr, role: p.role, d: 0 };
  }
  return d;
}
const mine = ROLES.map((role, i) => ({ id: "m" + i, role, team: "T" + i, v: 10, cr: 5 }));
const team = (extra = {}) => ({ roster: mine.map(p => ({ pid: p.id, role: p.role })), coach: null, cash: 0, coachPrices: {}, ...extra });

test("coefficiente allenatore come da tabella Dunkest", () => {
  assert.equal(coachCoef(10, 10.9), 1);
  assert.equal(coachCoef(12, 10), .91);
  assert.equal(coachCoef(5, 21), 1.6);
  assert.equal(coachCoef(undefined, 21), 1);
});

test("allenatore: positivo moltiplicato, negativo diviso", () => {
  const d = { coaches: { AAA: { avg: 4, games: [{ date: "d", opp: "BBB", pos: 10, neg: 4 }] } } };
  assert.equal(coachValue(d, "AAA", ["d"]).value, 6);
  assert.equal(coachValue(d, "AAA", ["d"], { AAA: 5, BBB: 21 }).value, 13.5);
  assert.equal(coachValue(d, "AAA", ["altro"]).value, 4);
});

test("squadScore coincide con l'ottimizzatore, anche con giocatori a riposo", () => {
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 60; k++) {
    const L = ROLES.map((role, i) => ({ pid: "p" + i, role, value: Math.round(rnd() * 400) / 10, resting: rnd() < .3, played: false, games: [] }));
    const best = optimize(L, G_SETTINGS)[0].total;
    const fast = squadScore(L.map(p => ({ role: p.role, v: p.value, rest: p.resting })));
    assert.ok(Math.abs(best - fast) < .11, `${best} vs ${fast}`);
  }
});

test("compra il più forte che ci sta nei crediti", () => {
  const d = world([...mine, { id: "ok", role: "G", team: "Z", v: 30, cr: 7 }, { id: "caro", role: "G", team: "Z", v: 60, cr: 40 }]);
  const { plans } = planTrades(d, team({ cash: 2 }), d.calendar);
  assert.equal(plans[0].swaps[0].in, "ok");
  assert.equal(plans[0].cash, 0);
  assert.equal(plans[0].net, Math.round((plans[0].gross - 5) * 10) / 10);
});

test("due scambi insieme: vende uno caro per finanziare l'altro", () => {
  const sq = mine.map((p, i) => (i === 8 ? { ...p, cr: 25, v: 12 } : p));
  const d = world([...sq, { id: "star", role: "A", team: "Z", v: 50, cr: 24 }, { id: "eco", role: "C", team: "Y", v: 9, cr: 5 }]);
  const { plans } = planTrades(d, team(), d.calendar);
  assert.deepEqual(plans.find(p => p.n === 2).swaps.map(s => s.in).sort(), ["eco", "star"]);
});

test("mai più di 3 della stessa squadra NBA e mai crediti negativi", () => {
  const extra = ROLES.map((role, i) => ({ id: "z" + i, role, team: "Z", v: 40 + i, cr: 5 }));
  const d = world([...mine, ...extra]);
  const { plans } = planTrades(d, team(), d.calendar);
  assert.equal(Math.max(...plans.map(p => p.n)), 3);
  assert.ok(plans.every(p => p.cash >= 0));
});

test("il mercato guarda solo giornate non cominciate e coperte dalle partite", () => {
  const d = world(mine);
  d.calendar.push({ week: 2, turns: ["2027-01-09"] });
  assert.deepEqual(marketWeeks(d, Date.parse("2027-01-01T00:00Z")).map(w => w.week), [1]);
  assert.deepEqual(marketWeeks(d, Date.parse("2027-01-02T01:00Z")), []);
});
