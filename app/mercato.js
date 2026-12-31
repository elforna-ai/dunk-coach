// Campionato globale Dunkest: allenatore, crediti e piano degli scambi.
// Nessuna dipendenza dalla pagina: usato dall'app e dai test (node).
import { giornataValues } from "./optimizer.js";

export const G_SETTINGS = {
  captainMult: 1.5, sixthMult: 1, benchMult: 0.5, restAverage: true,
  formations: ["1-2-2", "1-3-1", "2-1-2", "2-2-1", "3-1-1"],
};
export const MALUS = 5;      // punti per ogni scambio, senza Fantasy Pass
export const MAX_TEAM = 3;   // giocatori + allenatore della stessa squadra NBA
const FORM = G_SETTINGS.formations.map(f => f.split("-").map(Number));

/** Coefficiente dell'allenatore: dipende dalla differenza di prezzo con quello avversario. */
export function coachCoef(mine, opp) {
  if (!(mine > 0) || !(opp > 0)) return 1;
  const d = Math.round(Math.abs(mine - opp) * 100) / 100;
  const row = [[16, .70, 1.60], [12, .75, 1.50], [8, .79, 1.41], [6, .83, 1.32], [4, .87, 1.23], [2, .91, 1.14], [1, .95, 1.05]].find(r => d >= r[0]);
  return row ? (mine > opp ? row[1] : row[2]) : 1;
}

/** Punti attesi (o già presi) dall'allenatore di una squadra in una giornata. prices: {squadra: crediti}. */
export function coachValue(data, team, turns, prices = {}) {
  const c = (data.coaches || {})[team];
  if (!c) return { value: 0, game: null };
  const g = turns.map(d => c.games.find(x => x.date === d)).find(Boolean);
  if (!g) return { value: c.avg, game: null, resting: true };
  const k = coachCoef(prices[team], prices[g.opp]);
  const v = g.final ? (g.score > 0 ? g.score * k : g.score / k) : g.pos * k - g.neg / k;
  return { value: Math.round(v * 10) / 10, game: g, coef: k };
}

/** Punteggio della migliore formazione di 10 giocatori [{role, v, rest}] (4 guardie, 4 ali, 2 centri). */
export function squadScore(list) {
  const by = { G: [], A: [], C: [] };
  for (const p of list) by[p.role].push(p);
  for (const r in by) by[r].sort((a, b) => b.v - a.v);
  if (by.G.length < 3 || by.A.length < 3 || by.C.length < 2) return 0;
  let best = -Infinity;
  for (const [g, a, c] of FORM) {
    let s = 0, cap = 0, six = -Infinity;
    for (const [r, n] of [["G", g], ["A", a], ["C", c]]) {
      const L = by[r];
      for (let i = 0; i < L.length; i++) {
        const p = L[i];
        if (i < n) { s += p.v; if (!p.rest && p.v > cap) cap = p.v; }
        else { s += p.v * G_SETTINGS.benchMult; if (p.v > six) six = p.v; }
      }
    }
    s += cap * (G_SETTINGS.captainMult - 1) + (six > -Infinity ? six * (G_SETTINGS.sixthMult - G_SETTINGS.benchMult) : 0);
    if (s > best) best = s;
  }
  return best;
}

/** Giornate su cui ragiona il mercato: quelle non ancora cominciate e coperte dalle proiezioni. */
export function marketWeeks(data, now = Date.now()) {
  const games = data.games || [];
  const last = games.reduce((m, g) => (g.date > m ? g.date : m), "");
  return (data.calendar || []).filter(w => {
    const first = games.filter(g => g.date === w.turns[0]);
    return first.length && w.turns[w.turns.length - 1] <= last && Math.min(...first.map(g => Date.parse(g.utc))) > now;
  });
}

const tenths = x => Math.round(x * 10);

/**
 * Cerca gli scambi migliori.
 * team: {roster:[{pid, role}], coach: squadra, cash: crediti rimasti, coachPrices:{squadra: crediti}}
 * weeks: giornate considerate; malus: punti tolti per scambio; max: numero massimo di scambi.
 * Restituisce {base, plans:[{n, swaps:[{role, out, in, diff}], gross, net, cash}]}: il piano migliore per ogni numero di
 * scambi. gross = punti in più in tutte le giornate considerate, net = gross meno il malus.
 * Il prezzo di vendita è la quotazione attuale.
 */
export function planTrades(data, team, weeks, { malus = MALUS, max = 11 } = {}) {
  const credits = data.credits || {}, cp = team.coachPrices || {};
  const priced = Object.keys(credits).filter(id => data.players[id] && data.players[id].gp >= 5 && !team.roster.some(r => r.pid === id));
  const all = [...team.roster, ...priced.map(pid => ({ pid, role: credits[pid].role }))];
  const items = all.map(r => ({ id: r.pid, role: r.role, team: (data.players[r.pid] || {}).team, cr: tenths((credits[r.pid] || {}).cr || 0), w: [], v: 0 }));
  for (const w of weeks) giornataValues(data, all, w.turns, G_SETTINGS).forEach((x, i) => items[i].w.push({ role: items[i].role, v: x.value, rest: x.resting }));
  items.forEach(p => { p.v = p.w.reduce((s, x) => s + x.v, 0) / (weeks.length || 1); });
  const nr = team.roster.length;
  // allenatori: si possono comprare solo quelli di cui si conosce il prezzo
  const coachItem = t => {
    const w = weeks.map(k => ({ v: coachValue(data, t, k.turns, cp).value }));
    return { id: "HC:" + t, role: "HC", team: t, cr: tenths(cp[t] || 0), w, v: w.reduce((s, x) => s + x.v, 0) / (weeks.length || 1) };
  };
  const mine = items.slice(0, nr);
  if (team.coach) mine.push(coachItem(team.coach));
  const coaches = team.coach && cp[team.coach] > 0
    ? Object.keys(data.coaches || {}).filter(t => t !== team.coach && cp[t] > 0).map(coachItem) : [];

  // candidati: via chi ha già tanti giocatori migliori che costano uguale o meno
  const cands = { G: [], A: [], C: [], HC: coaches };
  for (const r of ["G", "A", "C"]) {
    const L = items.slice(nr).filter(p => p.role === r).sort((a, b) => b.v - a.v || a.cr - b.cr);
    for (const p of L) if (L.filter(q => q !== p && q.cr <= p.cr && (q.v > p.v || q.v === p.v && q.cr < p.cr)).length < 6) cands[r].push(p);
  }

  const budget = tenths(team.cash || 0) + mine.reduce((s, p) => s + p.cr, 0);
  const approx = sq => squadScore(sq.filter(p => p.role !== "HC")) + sq.reduce((s, p) => s + (p.role === "HC" ? p.v : 0), 0);
  const exact = sq => weeks.reduce((t, _, k) => t + squadScore(sq.filter(p => p.role !== "HC").map(p => p.w[k]))
    + sq.reduce((s, p) => s + (p.role === "HC" ? p.w[k].v : 0), 0), 0);
  const base = exact(mine);

  const plans = [];
  let beam = [{ sq: mine, swaps: [], cost: mine.reduce((s, p) => s + p.cr, 0) }];
  for (let n = 1; n <= Math.min(max, mine.length); n++) {
    const buckets = new Map(), seen = new Set();
    for (const st of beam) for (let i = 0; i < mine.length; i++) {
      if (st.sq[i] !== mine[i]) continue; // posto già cambiato
      const out = mine[i], used = {};
      st.sq.forEach((p, j) => { if (j !== i) used[p.team] = (used[p.team] || 0) + 1; });
      for (const c of cands[out.role]) {
        const cost = st.cost - out.cr + c.cr;
        // a metà strada si può sforare: lo scambio dopo può vendere un giocatore caro
        if (cost > budget + (n < mine.length ? 150 : 0) || (used[c.team] || 0) >= MAX_TEAM || st.sq.includes(c)) continue;
        const sq = st.sq.slice(); sq[i] = c;
        const key = sq.map(p => p.id).sort().join();
        if (seen.has(key)) continue;
        seen.add(key);
        const e = { sq, swaps: [...st.swaps, { role: out.role, out: out.id, in: c.id, diff: (out.cr - c.cr) / 10 }], cost, s: approx(sq) };
        const b = cost > budget ? 1000 + Math.floor(cost / 20) : Math.floor(cost / 20);
        const L = buckets.get(b) || buckets.set(b, []).get(b);
        L.push(e);
        if (L.length > 40) { L.sort((x, y) => y.s - x.s); L.length = 5; }
      }
    }
    beam = [...buckets.values()].flatMap(L => L.sort((x, y) => y.s - x.s).slice(0, 5));
    let best = null;
    for (const e of beam.filter(e => e.cost <= budget).sort((x, y) => y.s - x.s).slice(0, 25)) {
      const g = exact(e.sq) - base;
      if (!best || g > best.gross) best = { n, swaps: e.swaps, gross: g, cash: (budget - e.cost) / 10 };
    }
    if (best) {
      best.gross = Math.round(best.gross * 10) / 10;
      best.net = Math.round((best.gross - malus * n) * 10) / 10;
      plans.push(best);
    }
  }
  return { base: Math.round(base * 10) / 10, plans };
}
