// Dunkest Coach - calcolo del valore dei giocatori nella giornata e ottimizzatore di formazione.
// Nessuna dipendenza: usato dall'app e dai test (node).

export const ROLE_LABEL = { G: "Guardia", A: "Ala", C: "Centro" };
// I 10 giocatori schierati (5 titolari + 6° uomo + 4 in panchina) sono sempre 4 guardie, 4 ali e 2 centri.
export const LINEUP_ROLES = { G: 4, A: 4, C: 2 };

/** Ruoli che devono avere le riserve (6° uomo + panchina) con un certo modulo, es. "1-3-1" → {G:3, A:1, C:1}. */
export function reserveRoles(formation, roles = LINEUP_ROLES) {
  const [g, a, c] = formation.split("-").map(Number);
  return { G: roles.G - g, A: roles.A - a, C: roles.C - c };
}

/**
 * Valore atteso di ogni giocatore della rosa nella giornata.
 * data: data.json; roster: [{pid, role}]; turns: ["YYYY-MM-DD", ...]; settings: impostazioni lega.
 * Restituisce [{pid, role, name, team, value, played, resting, games:[...] }]
 */
export function giornataValues(data, roster, turns, settings) {
  const games = data.games || [];
  return roster.map(({ pid, role }) => {
    const p = data.players[pid];
    if (!p) return { pid, role, name: "?", team: "?", value: 0, played: false, resting: false, games: [], missing: true };
    const proj = data.projections[pid] || [];
    const out = { pid, role, name: p.name, team: p.team, value: 0, played: false, resting: false, games: [], player: p };
    for (const date of [...turns].sort()) {
      for (const g of games.filter(g => g.date === date && (g.home === p.team || g.away === p.team))) {
        const opp = g.home === p.team ? g.away : g.home;
        // se la squadra gioca due volte nella giornata, per Dunkest conta solo la prima (in grigio nell'app)
        if (out.games.some(x => !x.extra)) { out.games.push({ date, opp, gid: g.id, extra: true, final: g.status === "STATUS_FINAL" }); continue; }
        if (g.status === "STATUS_FINAL") {
          const l = (p.log || []).find(x => x.gid === g.id);
          const fpt = l && !l.dnp ? l.fpt : 0;
          out.games.push({ date, opp, gid: g.id, final: true, fpt, dnp: !l || l.dnp });
          out.value += fpt;
          out.played = true;
        } else {
          const pr = proj.find(x => x.gid === g.id);
          const exp = pr ? pr.exp : 0;
          out.games.push({ date, opp, gid: g.id, final: false, exp, proj: pr,
                           live: g.status !== "STATUS_SCHEDULED" });
          out.value += exp;
          if (g.status !== "STATUS_SCHEDULED") out.played = true; // partita iniziata: non più spostabile
        }
      }
    }
    if (!out.games.some(x => !x.extra)) {
      out.resting = true;
      out.value = settings.restAverage ? (p.avg || 0) : 0;
    }
    out.value = Math.round(out.value * 10) / 10;
    return out;
  });
}

function combos(arr, k) {
  const res = [];
  const rec = (start, acc) => {
    if (acc.length === k) { res.push(acc.slice()); return; }
    for (let i = start; i <= arr.length - (k - acc.length); i++) { acc.push(arr[i]); rec(i + 1, acc); acc.pop(); }
  };
  rec(0, []);
  return res;
}

/**
 * Trova la formazione migliore.
 * vals: output di giornataValues; lineup (facoltativo): formazione attuale salvata su Dunkest
 *   {starters:[pid], sixth:pid, bench:[pid], captain:pid} - conta solo per chi ha già giocato.
 * Regole Dunkest: chi ha già giocato non può entrare in quintetto/6° uomo dalla panchina,
 * un titolare che ha giocato può solo restare titolare o scendere in panchina (prende il 50%),
 * il capitano si può cambiare solo con uno che non ha ancora giocato.
 */
export function optimize(vals, settings, lineup = null) {
  const slotOf = {};
  if (lineup) {
    (lineup.starters || []).forEach(id => (slotOf[id] = "S"));
    if (lineup.sixth) slotOf[lineup.sixth] = "6";
    (lineup.bench || []).forEach(id => (slotOf[id] = "B"));
  }
  const locked = v => v.played && lineup;
  const canStart = v => !locked(v) || slotOf[v.pid] === "S";
  const canSixth = v => !locked(v) || slotOf[v.pid] === "6";
  const canBench = v => !locked(v) || slotOf[v.pid] === "B" || slotOf[v.pid] === "S";
  const mustSixth = v => locked(v) && slotOf[v.pid] === "6";
  const mustStartOrBench = v => locked(v) && slotOf[v.pid] === "S";
  const canCaptain = v => !v.resting && (!v.played || (lineup && lineup.captain === v.pid));

  const capX = settings.captainMult, sixX = settings.sixthMult, benX = settings.benchMult;
  const roles = settings.lineupRoles || LINEUP_ROLES;
  const results = [];

  for (const f of settings.formations) {
    const [g, a, c] = f.split("-").map(Number);
    const pool = r => vals.filter(v => v.role === r && canStart(v));
    const cg = combos(pool("G"), g), ca = combos(pool("A"), a), cc = combos(pool("C"), c);
    if (!cg.length || !ca.length || !cc.length) continue;
    let best = null;
    for (const G of cg) for (const A of ca) for (const C of cc) {
      const starters = [...G, ...A, ...C];
      const sIds = new Set(starters.map(v => v.pid));
      const rest = vals.filter(v => !sIds.has(v.pid)).sort((x, y) => y.value - x.value);
      // riserve (6° uomo + panchina): i 10 schierati hanno ruoli fissi (es. 4G-4A-2C),
      // quindi il modulo decide quante guardie, ali e centri vanno tra le riserve.
      const quota = { G: roles.G - g, A: roles.A - a, C: roles.C - c };
      const reserves = [];
      let ok = true;
      for (const r of ["G", "A", "C"]) {
        const ofRole = rest.filter(v => v.role === r);
        // prima chi è obbligato a restare (6° uomo o titolare già sceso in campo), poi i migliori
        const forced = ofRole.filter(v => mustSixth(v) || mustStartOrBench(v));
        if (forced.length > quota[r]) { ok = false; break; }
        const pick = [...forced];
        for (const v of ofRole) {
          if (pick.length >= quota[r]) break;
          if (!pick.includes(v) && (canBench(v) || canSixth(v))) pick.push(v);
        }
        if (pick.length < quota[r]) { ok = false; break; } // mancano giocatori di quel ruolo
        reserves.push(...pick);
      }
      if (!ok) continue;
      reserves.sort((x, y) => y.value - x.value);
      const sixth = reserves.find(mustSixth) || reserves.find(v => canSixth(v) && !mustStartOrBench(v)) || null;
      const bench = reserves.filter(v => v !== sixth);
      if (bench.some(v => !canBench(v))) continue;
      const tribune = rest.filter(v => !reserves.includes(v));
      // capitano
      const capCands = starters.filter(canCaptain);
      const captain = capCands.length ? capCands.reduce((m, v) => (v.value > m.value ? v : m)) : null;
      const total = starters.reduce((s, v) => s + v.value, 0)
        + (captain ? (capX - 1) * captain.value : 0)
        + (sixth ? sixX * sixth.value : 0)
        + bench.reduce((s, v) => s + benX * v.value, 0);
      if (!best || total > best.total) best = { formation: f, starters, captain, sixth, bench, tribune, total };
    }
    if (best) results.push(best);
  }
  results.sort((x, y) => y.total - x.total);
  results.forEach(r => (r.total = Math.round(r.total * 10) / 10));
  return results; // [0] = migliore, poi le alternative per modulo
}

/** Punteggio atteso di una formazione data (per confrontare con quella attuale). */
export function scoreLineup(vals, settings, lineup) {
  const by = Object.fromEntries(vals.map(v => [v.pid, v]));
  const val = id => (by[id] ? by[id].value : 0);
  let t = (lineup.starters || []).reduce((s, id) => s + val(id), 0);
  if (lineup.captain && by[lineup.captain] && !by[lineup.captain].resting) t += (settings.captainMult - 1) * val(lineup.captain);
  if (lineup.sixth) t += settings.sixthMult * val(lineup.sixth);
  t += (lineup.bench || []).reduce((s, id) => s + settings.benchMult * val(id), 0);
  return Math.round(t * 10) / 10;
}

/**
 * Piano tra un turno e l'altro (le sostituzioni su Dunkest sono solo manuali).
 * - Titolare di un turno presto con un panchinaro dello stesso ruolo che gioca dopo:
 *   se il titolare fa meno del previsto per il panchinaro, conviene scambiarli
 *   (il titolare scende in panchina al 50%, il panchinaro entra al 100%).
 * - Capitano: se gioca prima di un altro titolare, lo si può spostare su quello
 *   quando il capitano fa meno di quanto ci si aspetta dall'altro.
 * turns: date dei turni in ordine. Restituisce {moves:[{turn,out,in,below}], captain:{turn,from,to,below}|null}
 */
export function turnPlan(best, turns) {
  const turnOf = v => { const g = v.games && v.games.find(x => !x.extra); return g ? turns.indexOf(g.date) : -1; };
  const free = v => v && !v.resting && !v.played && turnOf(v) >= 0;
  const moves = [], used = new Set();
  for (const s of [...best.starters].filter(free).sort((a, b) => turnOf(a) - turnOf(b))) {
    const sub = best.bench
      .filter(b => free(b) && b.role === s.role && b.value > 0 && turnOf(b) > turnOf(s) && !used.has(b.pid))
      .sort((a, b) => b.value - a.value)[0];
    if (sub) { used.add(sub.pid); moves.push({ turn: turnOf(s), out: s, in: sub, below: Math.round(sub.value) }); }
  }
  let captain = null;
  const cap = best.captain;
  if (free(cap)) {
    const to = best.starters.filter(v => v !== cap && free(v) && turnOf(v) > turnOf(cap)).sort((a, b) => b.value - a.value)[0];
    if (to) captain = { turn: turnOf(cap), from: cap, to, below: Math.round(to.value) };
  }
  return { moves, captain };
}
