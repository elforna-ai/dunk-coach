// Scrive app/widget.json: la formazione consigliata della giornata in corso, in pochi KB,
// per il widget dell'iPhone (data.json è troppo grande per un widget).
// Uso: node pipeline/widget.mjs   (dopo pipeline/aggiorna.py)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { giornataValues, optimize, turnPlan } from "../app/optimizer.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SETTINGS = {
  captainMult: 2, sixthMult: 1, benchMult: 0.5, benchSize: 4, restAverage: true,
  formations: ["1-2-2", "1-3-1", "2-1-2", "2-2-1", "3-1-1"],
};

const usDate = ms => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const addDays = (d, n) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const shortName = n => { const p = (n || "?").split(" "); return p.length > 1 ? p[0][0] + ". " + p.slice(1).join(" ") : n; };

export function buildWidget(data, rosa, now = Date.now()) {
  const today = usDate(now);
  const cal = data.calendar || [];
  let week = null, turns, source;
  if (cal.length) {
    let i = cal.findIndex(w => w.turns[w.turns.length - 1] >= today);
    if (i < 0) i = cal.length - 1;
    week = cal[i].week; turns = cal[i].turns.slice(); source = "dunkest";
  } else {
    // come l'app senza calendario Dunkest: le prime due date con partite da oggi
    turns = [...new Set((data.games || []).map(g => g.date))].filter(d => d >= today && d <= addDays(today, 12)).sort().slice(0, 2);
    source = "nba";
  }
  const vals = giornataValues(data, rosa.map(r => ({ pid: r.pid, role: r.role })), turns, SETTINGS);
  const best = optimize(vals, SETTINGS)[0];
  if (!best) return { generatedAt: data.generatedAt, week, turns, source, lineup: [] };

  // nomi corti ("C. Flagg"), interi se due giocatori della rosa si confondono (Amen e Ausar Thompson)
  const counts = {};
  vals.forEach(v => { const s = shortName(v.name); counts[s] = (counts[s] || 0) + 1; });
  const nameOf = n => (counts[shortName(n)] > 1 ? n : shortName(n));
  const turnOf = v => { const g = v.games.find(x => !x.extra); return g ? turns.indexOf(g.date) + 1 : 0; };
  const row = (v, slot) => {
    const g = v.games.find(x => !x.extra);
    const inj = v.player && v.player.injury;
    return {
      pid: v.pid, name: nameOf(v.name), team: v.team, role: v.role, slot,
      cap: best.captain === v, value: v.value, turn: turnOf(v),
      opp: g ? g.opp : null, resting: v.resting,
      inj: inj ? inj.status : null,
    };
  };
  const lineup = [
    ...best.starters.slice().sort((a, b) => b.value - a.value).map(v => row(v, "S")),
    ...(best.sixth ? [row(best.sixth, "6")] : []),
    ...best.bench.map(v => row(v, "B")),
  ];
  const plan = turnPlan(best, turns);
  // inizio del primo turno non ancora cominciato
  let deadline = null;
  for (const d of turns) {
    const starts = (data.games || []).filter(g => g.date === d).map(g => Date.parse(g.utc));
    if (starts.length && Math.min(...starts) > now) { deadline = Math.min(...starts); break; }
  }
  return {
    generatedAt: data.generatedAt, week, turns, source, deadline,
    formation: best.formation, total: best.total, lineup,
    moves: plan.moves.map(m => ({ turn: m.turn + 1, out: nameOf(m.out.name), in: nameOf(m.in.name), below: m.below })),
    captainMove: plan.captain ? { from: nameOf(plan.captain.from.name), to: nameOf(plan.captain.to.name), below: plan.captain.below } : null,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const data = JSON.parse(readFileSync(join(ROOT, "app", "data.json"), "utf8"));
  const rosa = JSON.parse(readFileSync(join(ROOT, "pipeline", "notifiche.json"), "utf8")).rosa || [];
  const out = buildWidget(data, rosa);
  writeFileSync(join(ROOT, "app", "widget.json"), JSON.stringify(out));
  console.log(`Scritto app/widget.json: ${out.lineup.length} giocatori, totale ${out.total}, turni ${out.turns.join("/")}`);
}
