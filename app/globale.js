// Campionato globale Dunkest (contro tutti): formazione, mercato, squadra e regole.
// app.js passa gli attrezzi comuni con createGlobale(); lo stato sta in state.g, separato dalla lega tra amici.
import { giornataValues, optimize, scoreLineup, turnPlan, reserveRoles } from "./optimizer.js";
import { G_SETTINGS as S, MALUS, MAX_TEAM, coachValue, marketWeeks, planTrades } from "./mercato.js";

// Squadra iniziale (dagli screenshot): cognome, squadra, ruolo, posto
const SEED = [
  ["Nurkic", "UTA", "C", "S", "cap"], ["Antetokounmpo", "MIA", "A", "S"], ["Lendeborg", "GSW", "A", "S"], ["Mitchell", "MIA", "G", "S"], ["Jerome", "MEM", "G", "S"],
  ["Cissoko", "POR", "G", "6"], ["Proctor", "CLE", "G", "B"], ["Bryant", "CLE", "C", "B"], ["Thybulle", "LAL", "A", "B"], ["Martin", "DAL", "A", "B"],
];
const SEED_COACH = "UTA", SEED_CASH = 0.1;
// prezzi degli allenatori prima della giornata 27 (31/12/2026): poi si correggono nella scheda Squadra
const SEED_COACHES = { SAS: 11.9, BOS: 10.7, HOU: 10.1, LAL: 9.9, MIN: 9.9, NYK: 9.4, DET: 9.4, OKC: 9.3, PHI: 9, MIA: 8.8, DEN: 8.5, DAL: 8.3, ATL: 8.3, IND: 7.7, CLE: 7.5,
  MEM: 7.2, POR: 7.2, ORL: 7.2, TOR: 6.9, GSW: 6.6, PHX: 6, CHA: 5.9, BKN: 5.8, WAS: 5.5, CHI: 4.9, UTA: 4.8, MIL: 4, LAC: 4, NOP: 4, SAC: 4 };
const NEED = { G: 4, A: 4, C: 2 };
const ROLES = [["G", "guardie"], ["A", "ali"], ["C", "centri"]];

export function createGlobale(x) {
  const { $, $$, state, save, render, esc, norm, avatar, injTag, matchText, shortName, headshot, initials, fmtDay, fmtTime, dataAge, dataTime, nextDeadline, currentWeekIdx, findPid, roleCount, COURT_SVG, ICON_X } = x;
  const data = () => x.data();
  const r1 = v => Math.round(v * 10) / 10;
  const it = v => String(r1(v)).replace(".", ",");
  const sign = v => (v > 0 ? "+" : "") + it(v);
  const G = () => state.g;
  const credit = pid => (data().credits || {})[pid];
  const cr = pid => (credit(pid) || {}).cr || 0;
  const player = pid => data().players[pid] || { name: "?", team: "?" };
  // cognome, con l'iniziale se in squadra c'è un omonimo
  const label = n => { const s = shortName(n);
    return G().roster.filter(r => shortName(player(r.pid).name) === s).length > 1 ? `${n[0]}. ${s}` : s; };
  const empty = () => ({ roster: [], coach: null, cash: null, pass: false, coachPrices: {}, lineup: null, horizon: 5 });

  function seed() {
    const g = { ...empty(), tab: (G() || {}).tab || "form", coach: SEED_COACH, cash: SEED_CASH, coachPrices: { ...SEED_COACHES }, lineup: { starters: [], sixth: null, bench: [], captain: null }, missing: [] };
    for (const [sur, team, role, slot, cap] of SEED) {
      const pid = findPid(sur, team);
      if (!pid) { g.missing.push(`${sur} (${team})`); continue; }
      g.roster.push({ pid, role });
      if (slot === "S") g.lineup.starters.push(pid); else if (slot === "6") g.lineup.sixth = pid; else g.lineup.bench.push(pid);
      if (cap) g.lineup.captain = pid;
    }
    state.g = g; save();
  }
  function init() { if (!state.g) seed(); else state.g = { ...empty(), ...state.g }; }

  function dropFromLineup(pid) {
    const L = G().lineup; if (!L) return;
    L.starters = L.starters.filter(p => p !== pid); L.bench = L.bench.filter(p => p !== pid);
    if (L.sixth === pid) L.sixth = null;
    if (L.captain === pid) L.captain = null;
  }
  const row = (pid, role, right, sub, extra = "") => { const p = player(pid);
    return `<div class="it" data-pid="${pid}">${avatar(pid, p.name, role)}<div class="grow"><div class="nm2">${esc(p.name)} ${injTag(p)}</div>
      <div class="small muted">${sub}</div></div>${right}${extra}</div>`; };
  const squadProblems = () => {
    const g = G(), out = [], teams = {};
    for (const [r, l] of ROLES) { const n = g.roster.filter(p => p.role === r).length; if (n !== NEED[r]) out.push(`${n} ${l} su ${NEED[r]}`); }
    if (!g.coach) out.push("manca l'allenatore");
    [...g.roster.map(r => player(r.pid).team), g.coach].filter(Boolean).forEach(t => (teams[t] = (teams[t] || 0) + 1));
    for (const t in teams) if (teams[t] > MAX_TEAM) out.push(`${teams[t]} di ${t}, il massimo è ${MAX_TEAM}`);
    return out;
  };

  // ---------------------------------------------------------------- formazione
  function viewForm() {
    const g = G(), cal = data().calendar || [];
    if (!cal.length) { $("#view").innerHTML = `<div class="card pad">Il calendario Dunkest non è disponibile: riprova più tardi.</div>`; return; }
    const auto = currentWeekIdx(cal);
    const last = (data().games || []).reduce((m, k) => (k.date > m ? k.date : m), "");
    let end = cal.length - 1; // oltre le partite scaricate non ci sono proiezioni
    while (end > auto && cal[end].turns[cal[end].turns.length - 1] > last) end--;
    let i = cal.findIndex(w => w.week === g.week);
    if (i < auto || i > end) { i = auto; g.week = null; }
    const w = cal[i], turns = w.turns, dl = nextDeadline(turns);
    const vals = giornataValues(data(), g.roster, turns, S);
    const live = vals.some(v => v.played);
    const lock = live ? g.lineup : null;
    const res = squadProblems().some(p => /su \d/.test(p)) ? [] : optimize(vals, S, lock);
    const best = res[0];
    const coach = g.coach ? coachValue(data(), g.coach, turns, g.coachPrices) : { value: 0 };

    let h = `<div class="weekhead"><h2>Giornata ${w.week} <small>${i === auto ? "in corso" : "prossime"}</small></h2>
      <button class="chip icon" data-gwk="-1" aria-label="Giornata precedente" ${i <= auto ? "disabled" : ""}>‹</button>
      <button class="chip icon" data-gwk="1" aria-label="Giornata successiva" ${i >= end ? "disabled" : ""}>›</button></div>
      <div class="turns">${turns.map((d, k) => `<span class="chip on static"><b>T${k + 1}</b>${fmtDay(d)}</span>`).join("")}</div>
      <div class="hint">${dl ? `${dl.k === 0 ? "Schiera entro" : `Cambi per il T${dl.k + 1} entro`} <b>${esc(dl.when)}</b>. ` : "Giornata conclusa. "}Dati aggiornati ${dataAge()}.</div>`;
    if (state.loadError) h += `<div class="warn" style="margin-top:10px">Aggiornamento non riuscito: stai vedendo i dati di ${esc(fmtTime(dataTime()))}.</div>`;
    if (g.missing && g.missing.length) h += `<div class="warn" style="margin-top:10px">Non ho trovato nei dati: ${esc(g.missing.join(", "))}. Aggiungili dalla scheda Squadra.</div>`;
    const bindNav = () => $$("[data-gwk]").forEach(b => b.onclick = () => { g.week = cal[i + Number(b.dataset.gwk)].week; save(); render(); });
    if (!best) {
      $("#view").innerHTML = h + `<div class="card pad" style="margin-top:12px">${lock ? "Con chi ha già giocato non trovo una formazione valida: controlla in fondo alla scheda Squadra la formazione schierata." : `Squadra incompleta: ${esc(squadProblems().join(", "))}. Sistemala nella scheda Squadra.`}</div>`;
      bindNav(); return;
    }
    const total = r1(best.total + coach.value);
    const saved = g.lineup && g.lineup.starters.length === 5;
    const cur = saved ? r1(scoreLineup(vals, S, g.lineup) + coach.value) : null;
    h += `<div class="score"><div><div class="num">${it(total)}</div><div class="lbl">punti attesi con il modulo <b>${best.formation}</b></div></div>`;
    if (cur != null) { const d = r1(total - cur);
      h += `<div class="cmp">la tua attuale<b>${it(cur)}</b><span class="delta ${d > 0 ? "good" : ""}">${d > 0 ? sign(d) + " cambiando" : "già la migliore"}</span></div>`; }
    h += `</div>`;
    const ko = best.starters.concat(best.sixth || [], best.bench).filter(v => v.player && v.player.injury && !v.resting && !v.played && v.value === 0);
    if (ko.length) h += `<div class="warn">${esc(ko.map(v => label(v.name)).join(", "))}: ${ko.length > 1 ? "infortunati, prendono" : "infortunato, prende"} 0. Guarda la scheda Mercato.</div>`;
    if (live) h += `<div class="warn">Giornata in corso: chi ha già giocato non può entrare dalla panchina e il mercato è chiuso.</div>`;

    const pc = (v, sub, tag) => { const cap = best.captain === v;
      return `<div class="pc ${cap ? "cap" : ""} ${sub ? "sub" : ""}" data-pid="${v.pid}">${cap ? `<div class="badge" aria-label="Capitano">×1,5</div>` : ""}${tag ? `<div class="sixtag">${tag}</div>` : ""}
      <div class="mag"><span>${esc(initials(v.name))}</span><img src="${headshot(v.pid)}" alt="" onerror="this.remove()"></div>
      <div class="nm">${esc(label(v.name))}</div><div class="vl">${it(v.value)}</div><div class="mt">${v.role}${sub ? "" : " · " + esc(matchText(v, true))}</div></div>`; };
    const line = r => best.starters.filter(v => v.role === r).map(v => pc(v)).join("");
    h += `<div class="court" role="group" aria-label="Formazione">${COURT_SVG}<div class="line">${line("C")}</div><div class="line">${line("A")}</div><div class="line">${line("G")}</div>
      <div class="bench" role="group" aria-label="Sesto uomo e panchina"><div class="blbl">Sesto uomo e panchina</div>
      <div class="line">${best.sixth ? pc(best.sixth, true, "6°") : ""}${best.bench.map(v => pc(v, true)).join("")}</div></div></div>`;
    if (g.coach) { const k = coach.game;
      h += `<div class="card list" style="margin-top:10px"><div class="it"><div class="role">HC</div><div class="grow"><div class="nm2">Allenatore ${esc(g.coach)}</div>
        <div class="small muted">${k ? `${k.home ? "vs" : "@"} ${esc(k.opp)} · ${k.final ? "già giocata" : `vittoria ${Math.round(k.pWin * 100)}%`}` : "riposo: prende la sua media"}</div></div><div class="val">${it(coach.value)}</div></div></div>`; }
    const cap = best.captain;
    if (cap) h += `<div class="capnote"><b>Capitano ${esc(label(cap.name))}</b>: ${it(cap.value)} × 1,5 = ${it(cap.value * 1.5)} punti.</div>`;

    const same = (a, b) => a.length === b.length && a.every(p => b.includes(p));
    const ids = l => l.map(v => v.pid);
    const isSaved = saved && same(g.lineup.starters, ids(best.starters)) && g.lineup.sixth === (best.sixth && best.sixth.pid) && g.lineup.captain === (cap && cap.pid);
    h += `<div class="todo">${isSaved ? `<div class="saved">È la formazione che hai segnato come schierata.</div>`
      : `<button class="btn" id="gSave">Ho schierato questa formazione</button><div class="hint" style="text-align:center;margin-top:8px">Serve a giornata in corso, per tenere al suo posto chi ha già giocato.</div>`}</div>`;

    const plan = turnPlan(best, turns), by = {};
    if (plan.captain) (by[plan.captain.turn] ||= []).push(`Se <b>${esc(label(plan.captain.from.name))}</b> fa meno di ${plan.captain.below}, dai la fascia a <b>${esc(label(plan.captain.to.name))}</b>.`);
    for (const m of plan.moves) (by[m.turn] ||= []).push(`Se <b>${esc(label(m.out.name))}</b> fa meno di ${m.below}, mettilo in panchina e fai entrare <b>${esc(label(m.in.name))}</b>.`);
    if (turns.length > 1) h += `<div class="card pad plan"><h3>Cambi tra i turni</h3>${Object.keys(by).sort().map(t => `<div class="pl-turn">Dopo il T${+t + 1}</div><ul>${by[t].map(l => `<li>${l}</li>`).join("")}</ul>`).join("")
      || "<p>Nessun cambio da preparare.</p>"}<p class="hint">Dunkest non fa sostituzioni da solo: i cambi tra un turno e l'altro sono gratis, ma vanno fatti a mano.</p></div>`;
    h += `<div class="hint">Con il ${best.formation}, sesto uomo e panchina sono ${roleCount(reserveRoles(best.formation))}. Il sesto uomo conta per intero, la panchina metà.</div>
      <details class="fold"><summary><h2>Altri moduli <small>${res.length - 1} alternative</small></h2></summary><div class="card list">${res.map(r => `<div class="it"><div class="grow">${r.formation}</div><div class="val ${r === best ? "" : "muted"}">${it(r.total + coach.value)}</div></div>`).join("")}</div></details>`;
    $("#view").innerHTML = h;
    bindNav();
    if ($("#gSave")) $("#gSave").onclick = () => {
      g.lineup = { starters: ids(best.starters), sixth: best.sixth && best.sixth.pid, bench: ids(best.bench), captain: cap && cap.pid };
      save(); render();
    };
  }

  // ---------------------------------------------------------------- mercato
  let memo = {}; // il calcolo dura qualche secondo: si rifà solo se cambia qualcosa
  function viewMarket() {
    const g = G(), bad = squadProblems(), weeks = marketWeeks(data());
    let h = `<h2>Mercato <small>${g.pass ? "scambi gratis" : `ogni scambio −${MALUS} punti`}</small></h2>`;
    if (!Object.keys(data().credits || {}).length) { $("#view").innerHTML = h + `<div class="card pad">Le quotazioni Dunkest non sono ancora disponibili.</div>`; return; }
    if (bad.length) { $("#view").innerHTML = h + `<div class="card pad">Prima sistema la squadra: ${esc(bad.join(", "))}.</div>`; return; }
    if (!weeks.length) { $("#view").innerHTML = h + `<div class="card pad">Non ci sono ancora proiezioni per la prossima giornata.</div>`; return; }
    const opts = [...new Set([1, 3, weeks.length])].filter(n => n <= weeks.length).sort((a, b) => a - b);
    const hor = opts.includes(g.horizon) ? g.horizon : opts[opts.length - 1];
    const use = weeks.slice(0, hor), dl = nextDeadline(use[0].turns);
    h += `<div class="hint">Scambi per la <b>giornata ${use[0].week}</b>${dl ? `, da fare entro <b>${esc(dl.when)}</b>` : ""}. Se una giornata è in corso il mercato riapre alla fine.</div>
      ${g.cash == null ? `<div class="warn" style="margin-top:10px"><span>Scrivi nella scheda Squadra i crediti che ti restano: per ora li conto come zero.</span></div>` : ""}
      <div class="small muted" style="margin:14px 2px 6px">Guadagno calcolato su</div>
      <div class="seg" style="margin-bottom:12px">${opts.map(n => `<button data-hor="${n}" class="${n === hor ? "on" : ""}">${n === 1 ? "1 giornata" : `${n} giornate`}</button>`).join("")}</div><div id="plan"></div>${coachHint(use)}`;
    h += `<h2>Listino <small>punti attesi per giornata</small></h2>
      <div class="seg" style="margin-bottom:8px">${[["G", "Guardie"], ["A", "Ali"], ["C", "Centri"], ["HC", "Coach"]].map(([k, l]) => `<button data-mr="${k}" class="${(g.mrole || "G") === k ? "on" : ""}">${l}</button>`).join("")}</div>
      ${(g.mrole || "G") === "HC" ? "" : `<div class="seg" style="margin-bottom:10px">${[["v", "Più punti"], ["q", "Più punti per credito"]].map(([k, l]) => `<button data-ms="${k}" class="${(g.msort || "v") === k ? "on" : ""}">${l}</button>`).join("")}</div>`}
      <div class="card list">${listino(use)}</div>`;
    $("#view").innerHTML = h;
    $$("[data-hor]").forEach(b => b.onclick = () => { g.horizon = Number(b.dataset.hor); g.pick = null; save(); render(); });
    $$("[data-mr]").forEach(b => b.onclick = () => { g.mrole = b.dataset.mr; save(); render(); });
    $$("[data-ms]").forEach(b => b.onclick = () => { g.msort = b.dataset.ms; save(); render(); });

    const key = JSON.stringify([data().generatedAt, use.map(w => w.week), g.roster, g.coach, g.cash, g.pass, g.coachPrices]);
    if (memo.key === key) { showPlan(memo.res, hor); return; }
    $("#plan").innerHTML = `<div class="card pad muted" role="status">Cerco gli scambi migliori…</div>`;
    setTimeout(() => {
      if (memo.key !== key) memo = { key, res: planTrades(data(), { ...g, cash: g.cash || 0 }, use, { malus: g.pass ? 0 : MALUS }) };
      if ($("#plan")) showPlan(memo.res, hor);
    }, 60);
  }

  function showPlan(res, hor) {
    const g = G(), box = $("#plan");
    const good = res.plans.filter(p => p.net > 0);
    if (!good.length) { box.innerHTML = `<div class="card pad">Nessuno scambio conviene: i punti in più non ripagano il malus.</div>`; return; }
    const top = good.reduce((m, p) => (p.net > m.net ? p : m));
    const p = good.find(k => k.n === g.pick) || top;
    const side = (id, cls, role) => { const hc = role === "HC", t = hc ? id.slice(3) : player(id).team, price = hc ? g.coachPrices[t] || 0 : cr(id);
      return `<div class="sw ${cls}" ${hc ? "" : `data-pid="${id}"`}><b>${esc(hc ? `Coach ${t}` : shortName(player(id).name))}</b><span>${esc(t)} · ${it(price)} cr</span></div>`; };
    box.innerHTML = `<div class="chips">${good.map(k => `<button class="chip ${k === p ? "on" : ""}" data-pick="${k.n}">${k.n} ${k.n === 1 ? "scambio" : "scambi"}${k === top ? " · consigliato" : ""}</button>`).join("")}</div>
      <div class="score"><div><div class="num">${sign(p.net)}</div><div class="lbl">punti in ${hor === 1 ? "una giornata" : `${hor} giornate`}, malus già tolto</div></div>
      <div class="cmp">malus<b>${g.pass ? 0 : -MALUS * p.n}</b>crediti rimasti ${it(p.cash)}</div></div>
      <div class="card list">${p.swaps.map(s => `<div class="it swap"><div class="role">${s.role}</div>${side(s.out, "out", s.role)}<span class="arr" aria-label="al posto di lui">→</span>${side(s.in, "in", s.role)}</div>`).join("")}</div>
      <button class="btn sec" id="gDo">Ho fatto questi scambi su Dunkest</button>
      <div class="hint" style="margin-top:8px">Falli tutti insieme: alcuni acquisti si pagano con le altre vendite. Prima di confermare controlla prezzi e crediti su Dunkest.</div>`;
    const chips = box.querySelector(".chips"), on = chips.querySelector(".on"); // porta in vista il piano scelto
    chips.scrollLeft = on.offsetLeft - (chips.clientWidth - on.offsetWidth) / 2;
    $$("[data-pick]").forEach(b => b.onclick = () => { g.pick = Number(b.dataset.pick); save(); showPlan(res, hor); });
    $("#gDo").onclick = () => {
      if (!confirm(`Aggiorno la squadra con ${p.n === 1 ? "questo scambio" : `questi ${p.n} scambi`}?`)) return;
      for (const s of p.swaps) {
        if (s.role === "HC") { g.coach = s.in.slice(3); continue; }
        dropFromLineup(s.out);
        g.roster = g.roster.map(r => (r.pid === s.out ? { pid: s.in, role: s.role } : r));
      }
      g.cash = p.cash; g.pick = null; save(); window.scrollTo(0, 0); render();
    };
  }

  // l'allenatore pesa quanto un titolare: se manca qualche prezzo il piano non può proporre di cambiarlo
  function coachHint(weeks) {
    const g = G(), val = t => weeks.reduce((s, w) => s + coachValue(data(), t, w.turns, g.coachPrices).value, 0) / weeks.length;
    const best = Object.keys(data().coaches || {}).map(t => [t, val(t)]).sort((a, b) => b[1] - a[1]).slice(0, 5);
    if (g.coachPrices[g.coach] && best.every(([t]) => g.coachPrices[t])) return "";
    return `<div class="warn" style="margin-top:14px"><span>Il tuo allenatore (${esc(g.coach)}) vale ${it(val(g.coach))} a giornata. I migliori: ${best.map(([t, v]) => `<b>${esc(t)}</b> ${it(v)}`).join(", ")}.
      Scrivi i loro prezzi e il tuo nella scheda Squadra: così entrano negli scambi consigliati.</span></div>`;
  }

  function listino(weeks) {
    const g = G(), role = g.mrole || "G", n = weeks.length;
    if (role === "HC") return Object.keys(data().coaches || {}).map(t => ({ t, v: weeks.reduce((s, w) => s + coachValue(data(), t, w.turns, g.coachPrices).value, 0) / n }))
      .sort((a, b) => b.v - a.v).map(({ t, v }) => `<div class="it"><div class="role">HC</div><div class="grow"><div class="nm2">${esc(t)} ${t === g.coach ? '<span class="tag mine">mio</span>' : ""}</div>
        <div class="small muted">${g.coachPrices[t] ? `${it(g.coachPrices[t])} crediti` : "prezzo da scrivere in Squadra"}</div></div><div class="val">${it(v)}</div></div>`).join("");
    const mine = new Set(g.roster.map(r => r.pid));
    const L = Object.entries(data().credits).filter(([pid, c]) => c.role === role && data().players[pid] && data().players[pid].gp >= 5).map(([pid]) => ({ pid, role }));
    const sum = {};
    for (const w of weeks) giornataValues(data(), L, w.turns, S).forEach(v => (sum[v.pid] = (sum[v.pid] || 0) + v.value / n));
    const score = pid => (g.msort === "q" ? sum[pid] / Math.max(cr(pid), 1) : sum[pid]);
    return L.sort((a, b) => score(b.pid) - score(a.pid)).slice(0, 40).map(({ pid }) => { const c = credit(pid);
      return row(pid, role, `<div class="val">${it(sum[pid])}</div>`,
        `${esc(player(pid).team)} · ${it(c.cr)} cr${c.d ? ` <span class="${c.d > 0 ? "pos" : "neg"}">${sign(c.d)}</span>` : ""}${mine.has(pid) ? ' <span class="tag mine">mio</span>' : ""}`); }).join("");
  }

  // ---------------------------------------------------------------- squadra
  function viewTeam() {
    const g = G(), bad = squadProblems();
    const players = g.roster.reduce((s, r) => s + cr(r.pid), 0), coach = g.coachPrices[g.coach] || 0;
    let h = `<h2>La mia squadra <small>${g.roster.length} giocatori e un allenatore</small></h2>
      <div class="tiles hero"><div class="tile"><b>${it(players + coach)}</b><span>crediti in squadra</span></div><div class="tile"><b>${g.cash == null ? "?" : it(g.cash)}</b><span>rimasti</span></div>
        <div class="tile"><b>${g.cash == null ? "?" : it(players + coach + g.cash)}</b><span>in tutto</span></div></div>
      ${bad.length ? `<div class="warn">Squadra da sistemare: ${esc(bad.join(", "))}.</div>` : ""}
      ${g.coach && !coach ? `<div class="hint" style="margin-bottom:10px">Il totale non comprende l'allenatore: manca il suo prezzo.</div>` : ""}
      <div class="card"><div class="set"><label for="gCash">Crediti rimasti<div class="small muted">Li leggi nel mercato di Dunkest</div></label><input type="number" id="gCash" inputmode="decimal" step="0.1" min="0" value="${g.cash ?? ""}" placeholder="0"></div>
        <div class="set"><label for="gPass">Fantasy Pass attivo<div class="small muted">Scambi senza malus e 10 crediti in più: se lo attivi aggiorna anche i crediti rimasti</div></label><input type="checkbox" id="gPass" ${g.pass ? "checked" : ""}></div></div><div class="card list">`;
    for (const [r] of ROLES) for (const { pid } of g.roster.filter(k => k.role === r)) { const p = player(pid), c = credit(pid);
      h += row(pid, r, `<div class="val">${c ? it(c.cr) : "?"}</div>`, `${esc(p.team)} · media ${p.avg}${c && c.d ? ` · <span class="${c.d > 0 ? "pos" : "neg"}">${sign(c.d)}</span> in 5 giornate` : ""}`,
        `<button class="chip icon" data-gdel="${pid}" aria-label="Togli ${esc(p.name)}">${ICON_X}</button>`); }
    h += `</div><h2>Aggiungi giocatore</h2><input type="search" id="gAdd" enterkeyhint="search" autocorrect="off" autocapitalize="none" aria-label="Cerca giocatore" placeholder="Nome giocatore (es. Jokic)" value="${esc(state.gq || "")}"><div class="card list" style="margin-top:8px">`;
    const q = norm(state.gq || ""), has = new Set(g.roster.map(r => r.pid));
    const hits = q.length < 2 ? [] : Object.entries(data().players).filter(([pid, p]) => !has.has(pid) && norm(p.name).includes(q)).slice(0, 12);
    const roleOf = (pid, p) => (credit(pid) || {}).role || (p.pos === "F" ? "A" : p.pos);
    h += hits.map(([pid, p]) => { const full = g.roster.filter(r => r.role === roleOf(pid, p)).length >= NEED[roleOf(pid, p)];
      return `<div class="it"><div class="role">${roleOf(pid, p)}</div><div class="grow">${esc(p.name)}<div class="small muted">${esc(p.team)} · ${cr(pid) ? it(cr(pid)) + " cr" : "senza prezzo"}</div></div>
        ${full ? `<span class="small muted">ruolo pieno</span>` : `<button class="btn small" data-gadd="${pid}" data-r="${roleOf(pid, p)}">Aggiungi</button>`}</div>`; }).join("")
      || `<div class="muted small" style="padding:10px 0">${q.length < 2 ? "Prima togli chi hai venduto, poi scrivi almeno 2 lettere." : "Nessun risultato."}</div>`;
    const teams = Object.keys(data().coaches || {}).sort();
    h += `</div><h2>Allenatore</h2><div class="card"><div class="set"><label for="gCoach">Squadra allenata</label><select class="mini" id="gCoach">${teams.map(t => `<option ${t === g.coach ? "selected" : ""}>${t}</option>`).join("")}</select></div></div>
      <details class="fold" ${state.gOpen ? "open" : ""} id="gPrices"><summary><h2>Prezzi degli allenatori <small>${Object.keys(g.coachPrices).length} su ${teams.length}</small></h2></summary>
      <div class="hint" style="margin-bottom:8px">Dunkest non li pubblica sul sito: copiali dal mercato dell'app. Senza prezzo un allenatore non entra tra gli scambi consigliati. Servono anche per il coefficiente di difficoltà.</div>
      <div class="card">${teams.map(t => `<div class="set"><label for="hc${t}">${t}</label><input type="number" id="hc${t}" data-hc="${t}" inputmode="decimal" step="0.1" min="0" value="${g.coachPrices[t] ?? ""}" placeholder="–"></div>`).join("")}</div></details>
      <details class="fold"><summary><h2>Formazione schierata <small>correzione a mano</small></h2></summary><div class="card list">${editor()}</div></details>
      <button class="btn sec" id="gSeed" style="margin-top:14px">Ripristina la squadra degli screenshot</button>`;
    $("#view").innerHTML = h;
    const num = el => { const v = parseFloat(String(el.value).replace(",", ".")); return isNaN(v) || v < 0 ? null : v; };
    $("#gCash").onchange = e => { g.cash = num(e.target); save(); render(); };
    $("#gPass").onchange = e => { g.pass = e.target.checked; save(); };
    $("#gCoach").onchange = e => { g.coach = e.target.value; save(); render(); };
    $("#gPrices").ontoggle = e => { state.gOpen = e.target.open; };
    // niente ridisegno: si passa da un prezzo all'altro senza perdere la tastiera
    $$("[data-hc]").forEach(el => el.onchange = () => { const v = num(el); if (v) g.coachPrices[el.dataset.hc] = v; else delete g.coachPrices[el.dataset.hc]; save(); });
    $$("[data-gdel]").forEach(b => b.onclick = () => { const pid = b.dataset.gdel;
      if (!confirm(`Togliere ${player(pid).name} dalla squadra? I crediti rimasti li aggiorni tu.`)) return;
      g.roster = g.roster.filter(r => r.pid !== pid); dropFromLineup(pid); save(); render(); });
    $$("[data-gadd]").forEach(b => b.onclick = () => { g.roster.push({ pid: b.dataset.gadd, role: b.dataset.r }); g.missing = []; state.gq = ""; save(); render(); });
    const a = $("#gAdd");
    a.oninput = () => { state.gq = a.value; clearTimeout(a._t); a._t = setTimeout(() => { if (!a.isConnected) return; render(); const n = $("#gAdd"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
    $$("[data-gslot]").forEach(s => s.onchange = () => { const pid = s.dataset.gslot, L = (g.lineup ||= { starters: [], bench: [], sixth: null, captain: null });
      const c = L.captain; dropFromLineup(pid); L.captain = c;
      if (s.value === "S") L.starters.push(pid); if (s.value === "6") L.sixth = pid; if (s.value === "B") L.bench.push(pid); save(); });
    if ($("#gCap")) $("#gCap").onchange = e => { (g.lineup ||= { starters: [], bench: [], sixth: null, captain: null }).captain = e.target.value || null; save(); };
    $("#gSeed").onclick = () => { if (confirm("Ripristinare la squadra iniziale? Si perdono squadra e prezzi scritti a mano.")) { seed(); render(); } };
  }
  function editor() {
    const g = G(), L = g.lineup || { starters: [], bench: [] };
    const slot = pid => (L.starters.includes(pid) ? "S" : L.sixth === pid ? "6" : L.bench.includes(pid) ? "B" : "");
    return g.roster.map(({ pid, role }) => `<div class="it"><div class="role">${role}</div><div class="grow">${esc(player(pid).name)}</div><select class="mini" data-gslot="${pid}" aria-label="Posto di ${esc(player(pid).name)}">
      ${[["", "–"], ["S", "Titolare"], ["6", "6° uomo"], ["B", "Panchina"]].map(([k, l]) => `<option value="${k}" ${k === slot(pid) ? "selected" : ""}>${l}</option>`).join("")}</select></div>`).join("")
      + `<div class="it"><div class="grow"><label for="gCap">Capitano</label></div><select class="mini" id="gCap"><option value="">–</option>${g.roster.map(r => `<option value="${r.pid}" ${r.pid === L.captain ? "selected" : ""}>${esc(label(player(r.pid).name))}</option>`).join("")}</select></div>`;
  }

  // ---------------------------------------------------------------- regole
  function viewRules() {
    const kv = (a, b) => `<div class="kv"><span>${a}</span><span>${b}</span></div>`;
    $("#view").innerHTML = `<h2>Regole del globale</h2><div class="card">
      ${kv("Squadra", "4 guardie, 4 ali, 2 centri, 1 allenatore")}${kv("Titolari, sesto uomo e allenatore", "100%")}${kv("Panchina", "50%")}${kv("Capitano", "×1,5")}
      ${kv("Dalla stessa squadra NBA", `massimo ${MAX_TEAM}, allenatore compreso`)}${kv("Ogni scambio", `−${MALUS} punti, gratis col Pass`)}${kv("Scambi a giornata", "senza limite")}${kv("Mercato", "chiude un minuto prima della giornata")}
      ${kv("Squadra NBA a riposo", "media, senza bonus capitano")}</div>
      <h2>Crediti</h2><div class="card pad small"><p style="margin-top:0">Si parte da 95. La quotazione sale se il giocatore rende più di quanto costa e scende se rende meno: i crediti guadagnati restano a te e servono a comprare giocatori più forti.</p>
      <p class="muted" style="margin-bottom:0">Quotazioni e ruoli dei giocatori arrivano da Dunkest a ogni aggiornamento dei dati.</p></div>
      <h2>Allenatore</h2><div class="card pad small"><p style="margin:0">Vittoria da +15 a +35 e sconfitta da −7 a −30, secondo lo scarto. Se il tuo costa meno di quello avversario il voto migliora, se costa di più peggiora. Lo scarto atteso viene dalle quote; quando non ci sono ancora, dalla forza delle due squadre.</p></div>
      <h2>Coppa e classifiche</h2><div class="card">${kv("Dunkest Cup 2", "prime 4.000 alla fine della G33")}${kv("Playoff", "scambi gratis e illimitati")}
      <div class="kv"><span>Regolamento ufficiale</span><span><a href="https://docs.dunkest.com/fantasy-rules/team-creation" target="_blank" rel="noopener" style="color:var(--ball)">docs.dunkest.com</a></span></div></div>`;
  }

  return { init, views: { form: viewForm, market: viewMarket, team: viewTeam, rules: viewRules }, credit };
}
