import { giornataValues, optimize, scoreLineup, reserveRoles, turnPlan, LINEUP_ROLES, ROLE_LABEL } from "./optimizer.js";

// ------------------------------------------------------------------ stato
const LS = "dunkcoach.v1";
const APP_VERSION = 16; // tienilo uguale al numero di CACHE in sw.js
const DEFAULT_SETTINGS = {
  captainMult: 2, sixthMult: 1, benchMult: 0.5, benchSize: 4, restAverage: true,
  formations: ["1-2-2", "1-3-1", "2-1-2", "2-2-1", "3-1-1"], // Guardie-Ali-Centri
};
// Rosa iniziale (dagli screenshot): cognome, squadra, ruolo Dunkest, posto nella formazione salvata
const SEED = [
  ["Diabate", "CHA", "C", "S"], ["James", "PHI", "A", "S", "cap"], ["Wagner", "ORL", "A", "S"],
  ["Daniels", "ATL", "G", "S"], ["Thompson", "HOU", "G", "S"], ["Thompson", "DET", "A", "6"],
  ["Coward", "MEM", "G", "B"], ["McDaniels", "MIN", "A", "B"], ["Sabonis", "SAC", "C", "B"], ["Mitchell", "MIA", "G", "B"],
  ["Banchero", "ORL", "A", "T"], ["Edwards", "MIN", "G", "T"], ["Cunningham", "DET", "G", "T"], ["Flagg", "DAL", "A", "T"],
  ["Mara", "OKC", "C", "T"], ["Edgecombe", "PHI", "G", "T"], ["Zubac", "IND", "C", "T"], ["Bailey", "UTA", "A", "T"],
  ["Sarr", "WAS", "C", "T"],
];
// Giocatori già nelle altre squadre della lega (cognome, squadra NBA): non sono free agent
const TAKEN_SEED = [
  ["Wembanyama", "SAS"], ["Embiid", "PHI"], ["Davis", "WAS"], ["Barnes", "TOR"], ["Curry", "GSW"], ["Castle", "SAS"],
  ["Reaves", "LAL"], ["Dybantsa", "WAS"], ["Brunson", "NYK"], ["Lendeborg", "GSW"], ["Clingan", "POR"], ["Gafford", "DAL"],
  ["George", "BOS"], ["Peterson", "UTA"], ["Lillard", "POR"], ["Mobley", "CLE"], ["Markkanen", "UTA"], ["Harden", "CLE"], ["Kornet", "SAS"],
  ["Jokic", "DEN"], ["Adebayo", "MIA"], ["Avdija", "POR"], ["Gilgeous-Alexander", "OKC"], ["Haliburton", "IND"], ["Durant", "HOU"],
  ["George", "UTA"], ["Porter", "BKN"], ["Jaquez", "MIL"], ["Booker", "PHX"], ["Missi", "NOP"], ["Okongwu", "ATL"], ["Turner", "MIL"],
  ["Green", "GSW"], ["Johnson", "ATL"], ["Fontecchio", "MIA"], ["Poole", "NOP"], ["Ball", "MIN"], ["Young", "WAS"],
  ["Sengun", "HOU"], ["Antetokounmpo", "MIA"], ["Tatum", "BOS"], ["Herro", "MIL"], ["Murray", "DEN"], ["Acuff", "SAC"],
  ["Irving", "DAL"], ["Williamson", "NOP"], ["Murphy", "NOP"], ["Kessler", "LAL"], ["White", "CHA"], ["Giddey", "CHI"],
  ["Morant", "POR"], ["Robinson", "DET"], ["Kuminga", "MIN"], ["Kuzma", "MIL"], ["Duren", "DET"], ["Gobert", "MIN"], ["Hartenstein", "OKC"],
  ["Towns", "NYK"], ["Siakam", "IND"], ["Randle", "BKN"], ["Mitchell", "CLE"], ["Maxey", "PHI"], ["Garland", "LAC"],
  ["White", "BOS"], ["Robinson", "BOS"], ["Anunoby", "NYK"], ["Buzelis", "CHI"], ["Claxton", "CHI"], ["Edey", "MEM"],
  ["Allen", "CLE"], ["Boozer", "MEM"], ["Brown", "PHI"], ["Leonard", "TOR"], ["Doncic", "LAL"], ["Green", "NOP"], ["Knueppel", "CHA"],
];

let state = loadState();
let data = null;

function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(LS));
    if (s) return { ...s, settings: { ...DEFAULT_SETTINGS, ...s.settings } };
  } catch (e) { /* stato nuovo */ }
  return { settings: { ...DEFAULT_SETTINGS }, roster: null, turns: [], lineup: null, tab: "form", playersDate: null, roleFilter: "" };
}
const save = () => { localStorage.setItem(LS, JSON.stringify(state)); syncNotify(); };

// ------------------------------------------------------------------ notifiche (ntfy)
// L'app pubblica rosa e formazione schierata sul canale "<canale>-rosa"; ogni 15 minuti
// GitHub (pipeline/notifiche.py) le legge, controlla gli infortuni e scrive sul canale "<canale>".
const NTFY = "https://ntfy.sh";
const REPO_SECRETS = "https://github.com/elforna-ai/dunk-coach/settings/secrets/actions/new";
const NTFY_APP = "https://apps.apple.com/app/ntfy/id1625396347";
function notifyConfig() {
  if (!state.roster || !data) return null;
  const roster = state.roster.map(({ pid, role }) => {
    const p = data.players[pid] || {};
    return { pid, role, name: p.name || pid, team: p.team || "" };
  });
  const L = state.lineup;
  const lineup = L && L.starters.length ? { starters: L.starters, sixth: L.sixth, bench: L.bench, captain: L.captain } : null;
  return { v: 1, roster, lineup };
}
let notifyTimer = null;
function syncNotify(force = false) {
  const n = state.notify;
  if (!n || !n.topic) return;
  const cfg = notifyConfig();
  if (!cfg) return;
  const sig = JSON.stringify(cfg);
  // si rimanda se è cambiato qualcosa, o dopo 6 ore (ntfy tiene i messaggi 12 ore)
  if (!force && sig === n.sig && Date.now() - (n.sentAt || 0) < 6 * 3600e3) return;
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(async () => {
    try {
      const r = await fetch(`${NTFY}/${encodeURIComponent(n.topic)}-rosa`, { method: "POST", body: JSON.stringify({ ...cfg, t: Date.now() }) });
      if (!r.ok) throw new Error(r.status);
      n.sig = sig; n.sentAt = Date.now(); n.error = null;
    } catch (e) { n.error = String(e.message || e); }
    localStorage.setItem(LS, JSON.stringify(state));
    if (state.tab === "settings" && $("#notifyStatus")) $("#notifyStatus").innerHTML = notifyStatus();
  }, force ? 0 : 1500);
}
function notifyStatus() {
  const n = state.notify || {};
  if (n.error) return `<span class="neg">Invio non riuscito (${esc(n.error)}): riprova con la rete.</span>`;
  if (!n.sentAt) return "Rosa non ancora inviata.";
  const L = state.lineup, who = L && L.starters.length ? "formazione schierata (10 giocatori)" : "tutta la rosa (nessuna formazione segnata)";
  return `Controllo su: ${who}. Inviata ${esc(fmtTime(new Date(n.sentAt)))}.`;
}
function randomTopic() {
  const a = "abcdefghijkmnpqrstuvwxyz23456789", b = crypto.getRandomValues(new Uint8Array(14));
  return "dunkcoach-" + [...b].map(x => a[x % a.length]).join("");
}
function notifyCard() {
  const n = state.notify || {};
  if (!n.topic) return `<h2>Notifiche <small>infortuni sul telefono</small></h2><div class="card">
      <p class="small">Ti avvisa se un giocatore della formazione schierata finisce Out o Day-To-Day prima della sua partita,
      e di nuovo un'ora prima della palla a due se è ancora in dubbio. Funziona anche ad app chiusa.</p>
      <button class="btn" id="notifyOn">Attiva notifiche</button></div>`;
  const copy = (id, label) => `<button class="btn small sec" data-copy="${id}">${label}</button>`;
  return `<h2>Notifiche <small>infortuni sul telefono</small></h2><div class="card small">
      <ol class="steps">
        <li>Installa l'app gratuita <a href="${NTFY_APP}" target="_blank" rel="noopener">ntfy</a>.</li>
        <li>In ntfy tocca <b>+</b> e iscriviti al canale<div class="code">${esc(n.topic)} ${copy("topic", "Copia")}</div></li>
        <li>Una volta sola: il nome del canale va scritto su GitHub nel file <b>pipeline/notifiche.json</b>
          (o nel <a href="${REPO_SECRETS}" target="_blank" rel="noopener">secret</a> <b>NTFY_TOPIC</b>).</li>
      </ol>
      <div class="kv"><span>Stato</span><span id="notifyStatus">${notifyStatus()}</span></div>
      <p class="muted">Rosa e formazione si inviano da sole quando le cambi: segna sempre la formazione con "Ho schierato questa formazione".
      Il nome del canale è la tua chiave: non condividerlo.</p>
      <button class="btn sec" id="notifyTest">Manda una notifica di prova</button>
      <button class="btn sec" id="notifyOff" style="margin-top:8px">Disattiva</button></div>`;
}
function bindNotify() {
  const on = $("#notifyOn");
  if (on) on.onclick = () => { state.notify = { topic: randomTopic() }; save(); render(); };
  document.querySelectorAll("[data-copy]").forEach(b => b.onclick = async () => {
    try { await navigator.clipboard.writeText(state.notify.topic); b.textContent = "Copiato"; }
    catch (e) { prompt("Copia il nome del canale:", state.notify.topic); }
  });
  const t = $("#notifyTest");
  if (t) t.onclick = async () => {
    t.disabled = true;
    try {
      const r = await fetch(NTFY, { method: "POST", body: JSON.stringify({ topic: state.notify.topic, title: "Dunk Coach",
        message: "Notifiche attive: ti scrivo qui se un tuo giocatore è in dubbio prima della partita.", tags: ["basketball"] }) });
      t.textContent = r.ok ? "Inviata: controlla ntfy" : `Errore ${r.status}`;
    } catch (e) { t.textContent = "Invio non riuscito: controlla la rete"; }
    syncNotify(true);
  };
  const off = $("#notifyOff");
  if (off) off.onclick = () => {
    if (!confirm("Disattivare le notifiche? Ricordati di togliere il canale anche da GitHub (pipeline/notifiche.json).")) return;
    state.notify = null; save(); render();
  };
}

// ------------------------------------------------------------------ utilità
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = s => String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
const usToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const addDays = (d, n) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const fmtDay = d => new Date(d + "T12:00:00Z").toLocaleDateString("it-IT", { weekday: "short", day: "numeric", timeZone: "UTC" });
const fmtDate = d => new Date(d + "T12:00:00Z").toLocaleDateString("it-IT", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const pct = f => { const v = Math.round((f - 1) * 100); return v === 0 ? "0%" : (v > 0 ? "+" : "") + v + "%"; };
const cls = f => (f > 1.005 ? "pos" : f < 0.995 ? "neg" : "");
// foto rotonda con iniziali di riserva e lettera del ruolo
const avatar = (pid, name, role) => `<span class="av"><span>${esc(initials(name))}</span><span class="ph"><img src="${headshot(pid)}" alt="" loading="lazy" onerror="this.remove()"></span>${role ? `<i>${role}</i>` : ""}</span>`;
// mezzo campo disegnato col gesso (canestro in alto)
const COURT_SVG = `<svg viewBox="0 0 300 330" preserveAspectRatio="none" aria-hidden="true">
  <path d="M8 8H292V322H8Z"/><path d="M110 8V128H190V8"/><circle cx="150" cy="128" r="32"/>
  <path d="M30 8V78A132 132 0 0 0 270 78V8"/><path d="M135 26H165"/><circle cx="150" cy="34" r="7"/>
  <path d="M112 322A38 38 0 0 1 188 322"/></svg>`;
const ICON_X = `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;
// cognome; se in rosa c'è un omonimo aggiunge l'iniziale o, se serve, il nome intero
const label = n => {
  const sur = shortName(n);
  const same = state.roster.map(r => data.players[r.pid]).filter(p => p && shortName(p.name) === sur);
  if (same.length < 2) return sur;
  const first = String(n).split(" ")[0];
  // l'iniziale basta solo se non si ripete (Amen e Ausar Thompson sono entrambi "A.")
  return same.filter(p => p.name[0] === first[0]).length > 1 ? `${first} ${sur}` : `${first[0]}. ${sur}`;
};
const shortName = n => { const p = String(n).split(" "); return p.length > 1 ? p.slice(1).join(" ") : n; };

// Trova un giocatore per cognome e squadra (ignora Jr., III, ecc.)
function findPid(sur, team) {
  const s = norm(sur);
  const tokens = n => norm(n).replace(/\./g, "").split(" ").filter(w => !["jr", "sr", "ii", "iii", "iv"].includes(w));
  const hit = Object.entries(data.players).find(([, p]) => p.team === team && tokens(p.name).slice(1).join(" ").includes(s))
    || Object.entries(data.players).find(([, p]) => p.team === team && tokens(p.name).includes(s));
  return hit ? hit[0] : null;
}

function seedTaken() {
  state.taken = TAKEN_SEED.map(([sur, team]) => findPid(sur, team)).filter(Boolean);
  save();
}

function seedRoster() {
  const roster = [], lineup = { starters: [], sixth: null, bench: [], captain: null }, missing = [];
  for (const [sur, team, role, slot, cap] of SEED) {
    const pid = findPid(sur, team);
    if (!pid) { missing.push(`${sur} (${team})`); continue; }
    roster.push({ pid, role });
    if (slot === "S") lineup.starters.push(pid);
    if (slot === "6") lineup.sixth = pid;
    if (slot === "B") lineup.bench.push(pid);
    if (cap) lineup.captain = pid;
  }
  state.roster = roster;
  state.lineup = lineup;
  state.seedMissing = missing;
  save();
}

// età dei dati: generatedAt è in UTC (i file vecchi non hanno il fuso)
const dataTime = () => { const g = data.generatedAt; return new Date(/Z|[+-]\d\d:\d\d$/.test(g) ? g : g + "Z"); };
function dataAge() {
  const min = Math.round((Date.now() - dataTime()) / 60000);
  if (min < 60) return `${Math.max(min, 1)} min fa`;
  if (min < 48 * 60) return `${Math.round(min / 60)} ore fa`;
  return `${Math.round(min / 1440)} giorni fa`;
}
const fmtTime = d => d.toLocaleString("it-IT", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function gameDates() {
  const t = usToday();
  return [...new Set((data.games || []).map(g => g.date))].filter(d => d >= addDays(t, -3) && d <= addDays(t, 12)).sort();
}

// giornate e turni arrivano già pronti in data.calendar (vedi pipeline/calendario.py)
const calendar = () => (data && data.calendar) || [];
function currentWeekIdx(cal) {
  const t = usToday();
  const i = cal.findIndex(w => w.turns[w.turns.length - 1] >= t);
  return i < 0 ? cal.length - 1 : i;
}
function ensureTurns() {
  const cal = calendar();
  if (cal.length) {
    const auto = currentWeekIdx(cal);
    let i = state.weekSel != null ? cal.findIndex(w => w.week === state.weekSel) : -1;
    if (i < auto) { i = auto; state.weekSel = null; } // una giornata passata torna a quella in corso
    state.week = cal[i].week;
    state.turns = cal[i].turns.slice();
    save();
    return { cal, i, auto };
  }
  // senza calendario Dunkest: le prime due date con partite, si cambiano a mano
  const dates = gameDates();
  const t = usToday();
  const valid = state.turns.filter(d => dates.includes(d));
  if (!valid.length || valid[valid.length - 1] < addDays(t, -1)) {
    state.turns = dates.filter(d => d >= t).slice(0, 2);
  } else state.turns = valid;
  save();
  return null;
}

// primo orario utile per schierare: l'inizio del primo turno non ancora cominciato, in ora italiana
function nextDeadline(turns) {
  const now = Date.now();
  for (let k = 0; k < turns.length; k++) {
    const gs = (data.games || []).filter(g => g.date === turns[k]);
    if (!gs.length) continue;
    const start = Math.min(...gs.map(g => Date.parse(g.utc)));
    if (start > now) return { k, when: new Date(start).toLocaleString("it-IT", { timeZone: "Europe/Rome", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) };
  }
  return null;
}

// es. {G:3, A:1, C:1} → "3 guardie, 1 ala, 1 centro"
const roleCount = q => [["G", "guardia", "guardie"], ["A", "ala", "ali"], ["C", "centro", "centri"]]
  .filter(([k]) => q[k] > 0).map(([k, one, many]) => `${q[k]} ${q[k] === 1 ? one : many}`).join(", ").replace(/, ([^,]*)$/, " e $1");

function injTag(p) {
  if (!p || !p.injury) return p && p.missed >= 3 ? `<span class="tag dtd">fuori da ${p.missed} gare</span>` : "";
  const s = p.injury.status;
  return s === "Out" || s === "Suspension" ? `<span class="tag out">${s === "Out" ? "out" : "squalificato"}</span>` : `<span class="tag dtd">${esc(s)}</span>`;
}

function matchText(v, short = false) {
  if (v.resting) return "riposo";
  return v.games.filter(g => !(short && g.extra)).map(g => (g.extra ? `${g.opp} non conta` : g.final ? `✓ ${g.opp} ${g.fpt}` : `${g.proj && g.proj.home ? "vs" : "@"} ${g.opp}`)).join(" · ");
}

// ------------------------------------------------------------------ viste
function render() {
  document.querySelectorAll(".tabs button").forEach(b => { const on = b.dataset.tab === state.tab; b.classList.toggle("on", on); on ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"); });
  if (!data) { $("#view").innerHTML = `<div class="card muted">Caricamento dati…</div>`; return; }
  ({ form: viewForm, players: viewPlayers, roster: viewRoster, fa: viewFreeAgents, settings: viewSettings })[state.tab]();
  // tutto ciò che apre una scheda giocatore è raggiungibile da tastiera e VoiceOver
  document.querySelectorAll("#view [data-pid]").forEach(el => { el.setAttribute("role", "button"); el.tabIndex = 0; });
}
// un solo ascoltatore: tocco o Invio su un giocatore apre la sua scheda (non i pulsanti dentro la riga)
function onPick(e) {
  const el = e.target.closest("[data-pid]");
  if (!el || e.target.closest("button, select, input") && !e.target.closest("button[data-pid]")) return;
  if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  openPlayer(el.dataset.pid);
}
$("#view").addEventListener("click", onPick);
$("#view").addEventListener("keydown", onPick);

function viewForm() {
  const cw = ensureTurns();
  const S = state.settings;
  const vals = giornataValues(data, state.roster, state.turns, S);
  const anyPlayed = vals.some(v => v.played);
  const res = optimize(vals, S, anyPlayed ? state.lineup : null);
  const best = res[0];
  const by = Object.fromEntries(vals.map(v => [v.pid, v]));
  const current = state.lineup && state.lineup.starters.length ? scoreLineup(vals, S, state.lineup) : null;

  let h;
  if (cw) {
    const w = cw.cal[cw.i];
    const dl = nextDeadline(w.turns);
    h = `<div class="weekhead"><h2>Giornata ${w.week} <small>${cw.i === cw.auto ? "in corso" : "prossime"}</small></h2>
      <button class="chip icon" data-wk="-1" aria-label="Giornata precedente" ${cw.i <= cw.auto ? "disabled" : ""}>‹</button>
      <button class="chip icon" data-wk="1" aria-label="Giornata successiva" ${cw.i >= cw.cal.length - 1 ? "disabled" : ""}>›</button></div>
      <div class="turns">${w.turns.map((d, k) => `<span class="chip on static"><b>T${k + 1}</b>${fmtDay(d)}</span>`).join("")}</div>`;
    h += `<div class="hint">${dl ? `${dl.k === 0 ? "Schiera entro" : `Cambi per il T${dl.k + 1} entro`} <b>${esc(dl.when)}</b> (prima partita). ` : "Giornata conclusa. "}`
      + `Date USA, si gioca la notte italiana. ${w.verified.every(Boolean) ? "" : "Turni ricavati dal calendario NBA: se non coincidono con Dunkest dimmelo. "}Dati aggiornati ${dataAge()}.</div>`;
  } else {
    h = `<h2>Giornata <small>tocca i turni</small></h2><div class="chips">`;
    for (const d of gameDates()) {
      const i = state.turns.indexOf(d);
      h += `<button class="chip ${i >= 0 ? "on" : ""}" data-turn="${d}">${i >= 0 ? `<b>T${i + 1}</b>` : ""}${fmtDate(d)}</button>`;
    }
    h += `</div><div class="hint">Date USA: si gioca la notte italiana successiva. Dati aggiornati ${dataAge()}.</div>`;
  }
  if (state.loadError) h += `<div class="warn" style="margin-top:10px">Aggiornamento non riuscito: stai vedendo i dati di ${esc(fmtTime(dataTime()))}. <button class="link" id="retry">Riprova</button></div>`;

  if (state.seedMissing && state.seedMissing.length)
    h += `<div class="warn" style="margin-top:10px">Non ho trovato nei dati: ${esc(state.seedMissing.join(", "))}. Aggiungili dalla scheda Rosa.</div>`;

  if (!best) { $("#view").innerHTML = h + `<div class="card pad">Nessuna formazione valida: servono almeno 4 guardie, 4 ali e 2 centri in rosa e almeno un modulo attivo. Controlla le schede Rosa e Regole.</div>`; bindForm(); return; }

  h += `<div class="score"><div><div class="num">${best.total}</div>
        <div class="lbl">punti attesi con il modulo <b>${best.formation}</b></div></div>`;
  if (current != null) {
    const d = Math.round((best.total - current) * 10) / 10;
    h += `<div class="cmp">la tua attuale<b>${current}</b>
          <span class="delta ${d > 0 ? "good" : ""}">${d > 0 ? "+" + d + " cambiando" : "già la migliore"}</span></div>`;
  }
  h += `</div>`;

  const warnings = [];
  for (const v of [...best.starters, best.sixth].filter(Boolean)) {
    const inj = v.player && v.player.injury;
    if (inj && inj.status !== "Out") warnings.push(`${v.name}: ${inj.status} — controlla prima della partita`);
    if (v.missing) warnings.push(`Giocatore senza dati in rosa`);
  }
  const restIn = [...best.starters, best.sixth].filter(v => v && v.resting);
  // la formazione salvata deve avere 4 guardie, 4 ali e 2 centri tra i 10 schierati
  if (state.lineup && state.lineup.starters.length) {
    const L = state.lineup, ten = [...L.starters, L.sixth, ...L.bench].filter(Boolean);
    const n = r => ten.filter(id => (by[id] || {}).role === r).length;
    if (ten.length === 10 && (n("G") !== LINEUP_ROLES.G || n("A") !== LINEUP_ROLES.A || n("C") !== LINEUP_ROLES.C))
      warnings.push(`La formazione salvata ha ${n("G")} guardie, ${n("A")} ali e ${n("C")} centri: su Dunkest i 10 schierati devono essere 4 guardie, 4 ali e 2 centri.`);
  }
  if (state.lineup && state.lineup.starters.length) {
    for (const id of [...state.lineup.starters, state.lineup.sixth].filter(Boolean)) {
      const v = by[id], inj = v && v.player && v.player.injury;
      if (v && inj && inj.status === "Out" && !v.resting && !v.played)
        warnings.push(`${label(v.name)} è fuori per infortunio ma la sua squadra gioca: prende 0. Toglilo dalla formazione su Dunkest.`);
    }
  }
  if (anyPlayed) warnings.push("Giornata in corso: i vincoli Dunkest (chi ha già giocato non può entrare) sono applicati alla tua formazione attuale.");
  for (const w of warnings) h += `<div class="warn">${esc(w)}</div>`;
  if (restIn.length && S.restAverage)
    h += `<div class="hint" style="margin:0 2px 10px">${esc(restIn.map(v => label(v.name)).join(", ").replace(/, ([^,]*)$/, " e $1"))} ${restIn.length > 1 ? "riposano" : "riposa"}: conta la media stagionale, anche da infortunati (regola Dunkest, si cambia in Regole).</div>`;

  const card = v => { const isCap = best.captain && best.captain.pid === v.pid;
    return `<div class="pc ${isCap ? "cap" : ""}" data-pid="${v.pid}">${isCap ? `<div class="badge" aria-label="Capitano">×2</div>` : ""}
      <div class="mag"><span>${esc(initials(v.name))}</span><img src="${headshot(v.pid)}" alt="" onerror="this.remove()"></div>
      <div class="nm">${esc(label(v.name))}</div><div class="vl">${v.value}</div><div class="mt">${v.role} · ${esc(matchText(v, true))}</div></div>`; };
  const line = r => best.starters.filter(v => v.role === r).map(card).join("");
  const sub = (v, tag) => `<div class="pc sub" data-pid="${v.pid}">${tag ? `<div class="sixtag">${tag}</div>` : ""}
      <div class="mag"><span>${esc(initials(v.name))}</span><img src="${headshot(v.pid)}" alt="" onerror="this.remove()"></div>
      <div class="nm">${esc(label(v.name))}</div><div class="vl">${v.value}</div><div class="mt">${v.role}</div></div>`;
  const benchRow = [best.sixth && sub(best.sixth, "6°"), ...best.bench.map(v => sub(v))].filter(Boolean).join("");
  h += `<div class="court" role="group" aria-label="Formazione">${COURT_SVG}<div class="line">${line("C")}</div><div class="line">${line("A")}</div><div class="line">${line("G")}</div>
      <div class="bench" role="group" aria-label="Sesto uomo e panchina"><div class="blbl">Sesto uomo e panchina</div><div class="line">${benchRow}</div></div></div>`;

  const cap = best.captain;
  if (cap) {
    const top = best.starters.reduce((m, v) => (v.value > m.value ? v : m));
    const why = top !== cap && top.resting ? ` ${esc(label(top.name))} vale di più ma è a riposo: la media non raddoppia.`
      : top !== cap && top.played ? ` ${esc(label(top.name))} ha già giocato.` : "";
    h += `<div class="capnote"><b>Capitano ${esc(label(cap.name))}</b>: ${cap.value} × ${S.captainMult} = ${Math.round(cap.value * S.captainMult * 10) / 10} punti.${why}</div>`;
  }
  const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));
  const L0 = state.lineup;
  const isSaved = L0 && same(L0.starters, best.starters.map(v => v.pid)) && L0.sixth === (best.sixth && best.sixth.pid)
    && same(L0.bench, best.bench.map(v => v.pid)) && L0.captain === (cap && cap.pid);
  h += `<div class="todo">
      ${isSaved ? `<div class="saved">È la formazione che hai segnato come schierata${state.lineupSavedAt ? ` (${esc(fmtTime(new Date(state.lineupSavedAt)))})` : ""}.</div>`
        : `<button class="btn" id="copyBest">Ho schierato questa formazione</button>
           <div class="hint" style="text-align:center;margin-top:8px">Serve a giornata in corso: chi ha già giocato resta al suo posto.</div>`}
    </div>`;

  // piano tra i turni: su Dunkest i cambi sono solo manuali, quindi li prepariamo prima
  if (state.turns.length > 1) {
    const plan = turnPlan(best, state.turns);
    const lines = [];
    if (plan.captain) lines.push(`Se <b>${esc(label(plan.captain.from.name))}</b> fa meno di ${plan.captain.below}, sposta il ×2 su <b>${esc(label(plan.captain.to.name))}</b> (gioca nel T${plan.captain.to.games.find(g => !g.extra) ? state.turns.indexOf(plan.captain.to.games.find(g => !g.extra).date) + 1 : ""}).`);
    for (const m of plan.moves)
      lines.push(`Se <b>${esc(label(m.out.name))}</b> fa meno di ${m.below}, mettilo in panchina e fai entrare <b>${esc(label(m.in.name))}</b>.`);
    const byTurn = {};
    if (plan.captain) (byTurn[plan.captain.turn] ||= []).push(lines[0]);
    plan.moves.forEach((m, j) => (byTurn[m.turn] ||= []).push(lines[j + (plan.captain ? 1 : 0)]));
    const body = Object.keys(byTurn).sort().map(t => `<div class="pl-turn">Dopo il T${+t + 1}</div><ul>${byTurn[t].map(l => `<li>${l}</li>`).join("")}</ul>`).join("");
    h += `<div class="card pad plan"><h3>Cambi tra i turni</h3>${body || `<p>Nessun cambio da preparare: le riserve giocano nello stesso turno dei titolari o prima.</p>`}
      <p class="hint">Le soglie sono i punti previsti per chi entra: è una stima. Se non tocchi niente va bene lo stesso.</p></div>`;
  }

  const item = (v, extra = "") => `<div class="it" data-pid="${v.pid}">${avatar(v.pid, v.name, v.role)}
      <div class="grow"><div class="nm2">${esc(v.name)} ${injTag(v.player)}${v.played ? '<span class="tag done">giocato</span>' : ""}</div>
      <div class="small muted">${esc(v.team)} · ${esc(matchText(v))}${extra}</div></div><div class="val">${v.value}</div></div>`;
  h += `<div class="hint" style="margin-top:14px">Con il ${best.formation}, sesto uomo e panchina devono essere ${roleCount(reserveRoles(best.formation))}.</div>`;
  const share = m => (m >= 1 ? "conta per intero" : m === 0.5 ? "conta metà" : m <= 0 ? "non conta" : `conta ${Math.round(m * 100)}%`);
  h += `<h2 style="margin-top:12px">Sesto uomo <small>${share(S.sixthMult)}</small></h2><div class="card list">${best.sixth ? item(best.sixth) : "—"}</div>`;
  h += `<h2>Panchina <small>${share(S.benchMult)}</small></h2><div class="card list">${best.bench.map(v => item(v)).join("") || "—"}</div>`;
  h += `<details class="fold"><summary><h2>Tribuna <small>${best.tribune.length} giocatori, non contano</small></h2></summary>
        <div class="card list">${best.tribune.map(v => item(v)).join("") || "—"}</div></details>`;
  h += `<details class="fold"><summary><h2>Altri moduli <small>${res.length - 1} alternative</small></h2></summary><div class="card list">${res.map(r => `<div class="it"><div class="grow">${r.formation}
        <div class="small muted">capitano ${esc(r.captain ? shortName(r.captain.name) : "—")}</div></div><div class="val ${r === best ? "" : "muted"}">${r.total}</div></div>`).join("")}</div></details>`;
  h += `<details class="fold"><summary><h2>Modifica a mano <small>la formazione salvata su Dunkest</small></h2></summary>
        <div class="card list">${lineupEditor(by)}</div></details>`;

  $("#view").innerHTML = h;
  bindForm(best);
}

function lineupEditor(by) {
  const L = state.lineup || { starters: [], bench: [], sixth: null, captain: null };
  const slot = pid => (L.starters.includes(pid) ? "S" : L.sixth === pid ? "6" : L.bench.includes(pid) ? "B" : "T");
  return state.roster.map(({ pid, role }) => {
    const v = by[pid]; const s = slot(pid);
    return `<div class="it"><div class="role">${role}</div><div class="grow">${esc(v ? v.name : pid)}</div>
      <button class="chip ${L.captain === pid ? "on" : ""}" data-cap="${pid}" aria-label="Capitano ${esc(v ? v.name : pid)}" aria-pressed="${L.captain === pid}">×2</button>
      <select class="mini" data-slot="${pid}">${[["S", "Titolare"], ["6", "6° uomo"], ["B", "Panchina"], ["T", "Tribuna"]]
        .map(([k, l]) => `<option value="${k}" ${k === s ? "selected" : ""}>${l}</option>`).join("")}</select></div>`;
  }).join("");
}

function bindForm(best) {
  document.querySelectorAll("[data-turn]").forEach(b => b.onclick = () => {
    const d = b.dataset.turn;
    state.turns = state.turns.includes(d) ? state.turns.filter(x => x !== d) : [...state.turns, d].sort();
    if (!state.turns.length) state.turns = [d];
    save(); render();
  });
  document.querySelectorAll("[data-wk]").forEach(b => b.onclick = () => {
    const cal = calendar(), i = cal.findIndex(w => w.week === state.week) + Number(b.dataset.wk);
    if (cal[i]) { state.weekSel = cal[i].week; save(); render(); }
  });
  $("#retry") && ($("#retry").onclick = loadData);
  const cb = $("#copyBest");
  if (cb && best) cb.onclick = () => {
    state.lineup = { starters: best.starters.map(v => v.pid), sixth: best.sixth && best.sixth.pid,
                     bench: best.bench.map(v => v.pid), captain: best.captain && best.captain.pid };
    state.lineupSavedAt = Date.now();
    save(); render();
  };
  document.querySelectorAll("[data-slot]").forEach(sel => sel.onchange = () => {
    const pid = sel.dataset.slot, L = state.lineup;
    L.starters = L.starters.filter(x => x !== pid); L.bench = L.bench.filter(x => x !== pid);
    if (L.sixth === pid) L.sixth = null;
    if (sel.value === "S") L.starters.push(pid);
    if (sel.value === "B") L.bench.push(pid);
    if (sel.value === "6") L.sixth = pid;
    save(); render();
  });
  document.querySelectorAll("[data-cap]").forEach(b => b.onclick = () => { state.lineup.captain = b.dataset.cap; save(); render(); });
}

function viewPlayers() {
  const dates = gameDates().filter(d => d >= usToday());
  if (!state.playersDate || !dates.includes(state.playersDate)) state.playersDate = dates[0];
  const d = state.playersDate;
  const mine = new Set((state.roster || []).map(r => r.pid));
  const roleOf = Object.fromEntries((state.roster || []).map(r => [r.pid, r.role]));
  const q = norm(state.q || "");
  const rows = [];
  for (const [pid, prs] of Object.entries(data.projections)) {
    const p = data.players[pid];
    for (const pr of prs.filter(x => x.date === d)) {
      const role = roleOf[pid] || (p.pos === "F" ? "A" : p.pos);
      if (state.roleFilter && role !== state.roleFilter) continue;
      if (q && !norm(p.name).includes(q) && !norm(p.team).includes(q)) continue;
      rows.push({ pid, p, pr, role });
    }
  }
  rows.sort((a, b) => b.pr.exp - a.pr.exp);
  let h = `<h2>Proiezioni <small>per data</small></h2><div class="chips">${dates.map(x => `<button class="chip ${x === d ? "on" : ""}" data-pd="${x}">${fmtDate(x)}</button>`).join("")}</div>
    <div class="row" style="margin:10px 0"><input type="search" id="q" enterkeyhint="search" autocorrect="off" autocapitalize="none" placeholder="Cerca giocatore o squadra" value="${esc(state.q || "")}"></div>
    <div class="seg" style="margin-bottom:10px">${[["", "Tutti"], ["G", "Guardie"], ["A", "Ali"], ["C", "Centri"]].map(([k, l]) =>
      `<button data-rf="${k}" class="${state.roleFilter === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="card list">`;
  h += rows.slice(0, 120).map(({ pid, p, pr, role }) => `<div class="it" data-pid="${pid}">${avatar(pid, p.name, role)}
      <div class="grow"><div class="nm2">${esc(p.name)} ${mine.has(pid) ? '<span class="tag mine">mio</span>' : ""}${injTag(p)}</div>
      <div class="small muted">${esc(p.team)} ${pr.home ? "vs" : "@"} ${esc(pr.opp)} · media ${p.avg} · ${p.minProj}'</div></div>
      <div class="val">${pr.exp}</div></div>`).join("") || `<div class="muted">Nessuna partita.</div>`;
  $("#view").innerHTML = h + `</div>`;
  document.querySelectorAll("[data-pd]").forEach(b => b.onclick = () => { state.playersDate = b.dataset.pd; save(); render(); });
  document.querySelectorAll("[data-rf]").forEach(b => b.onclick = () => { state.roleFilter = b.dataset.rf; save(); render(); });
  const qi = $("#q");
  qi.oninput = () => { state.q = qi.value; clearTimeout(qi._t); qi._t = setTimeout(() => { render(); const n = $("#q"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
}

// ------------------------------------------------------------------ free agent
const roleOfPlayer = p => (p.pos === "F" ? "A" : p.pos);
const isOut = p => !!p.injury && ["Out", "Suspension"].includes(p.injury.status);
// valore "di forma" per giornata: rendimento recente × minuti previsti (0 se fermo)
const formValue = (p, healthy = false) => (!healthy && isOut(p) ? 0 : Math.round(p.rate * p.minProj * 10) / 10);

// punti attesi a giornata della formazione migliore con una certa rosa
function rosterStrength(roster) {
  const vals = roster.map(({ pid, role, value }) => ({ pid, role, value, played: false, resting: false, games: [] }));
  const best = optimize(vals, state.settings)[0];
  return best ? best.total : 0;
}

function viewFreeAgents() {
  const mine = new Set(state.roster.map(r => r.pid));
  const taken = new Set(state.taken || []);
  const role = state.faRole || "G";
  // chi sostituire: di default il tuo infortunato più "pesante" in quel ruolo
  const myRole = state.roster.filter(r => r.role === role && data.players[r.pid]);
  const outFirst = [...myRole].sort((a, b) => (isOut(data.players[b.pid]) - isOut(data.players[a.pid])) || (formValue(data.players[a.pid], true) - formValue(data.players[b.pid], true)));
  let repl = state.faReplace && myRole.some(r => r.pid === state.faReplace) ? state.faReplace : (outFirst[0] || {}).pid;

  const base = state.roster.filter(r => data.players[r.pid]).map(r => ({ ...r, value: formValue(data.players[r.pid]) }));
  const baseStrength = rosterStrength(base);
  const fa = Object.entries(data.players)
    .filter(([pid, p]) => !mine.has(pid) && !taken.has(pid) && roleOfPlayer(p) === role && p.gp >= 3)
    .map(([pid, p]) => ({ pid, p, value: formValue(p) }))
    .sort((a, b) => b.value - a.value).slice(0, 15);
  for (const f of fa) {
    const swapped = base.filter(r => r.pid !== repl).concat([{ pid: f.pid, role, value: f.value }]);
    f.gain = Math.round((rosterStrength(swapped) - baseStrength) * 10) / 10;
  }
  const rp = repl && data.players[repl];

  let h = `<h2>Free agent <small>sostituzione per infortunio</small></h2>
    <div class="seg" style="margin-bottom:10px">${[["G", "Guardie"], ["A", "Ali"], ["C", "Centri"]].map(([k, l]) =>
      `<button data-far="${k}" class="${role === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="card pad"><div class="small muted" style="margin-bottom:6px">Al posto di</div>
      <select id="faRepl">${myRole.map(r => { const p = data.players[r.pid];
        return `<option value="${r.pid}" ${r.pid === repl ? "selected" : ""}>${esc(p.name)} · ${formValue(p, true)}${isOut(p) ? " · OUT" : ""}</option>`; }).join("")}</select>
      ${rp ? `<div class="small muted" style="margin-top:8px">${isOut(rp) ? `${esc(rp.name)} è fermo: ${esc(rp.injury.comment)}` : `${esc(rp.name)} è disponibile: la sostituzione vale solo per infortuni gravi.`}</div>` : ""}
    </div>
    <div class="small muted" style="margin:0 4px 8px">Guadagno = punti in più a giornata della tua formazione migliore, con la forma attuale. Ruoli secondo ESPN: verifica quello Dunkest.</div>
    <div class="card list">`;
  h += fa.map(({ pid, p, value, gain }) => `<div class="it" data-pid="${pid}">${avatar(pid, p.name, role)}<div class="grow"><div class="nm2">${esc(p.name)} ${injTag(p)}</div>
      <div class="small muted">${esc(p.team)} · forma ${value} · media ${p.avg}</div></div>
      <div class="val ${gain > 0 ? "pos" : "muted"}" style="min-width:56px">${gain > 0 ? "+" : ""}${gain}</div>
      <button class="chip icon" data-take="${pid}" aria-label="Segna ${esc(p.name)} come già preso">${ICON_X}</button></div>`).join("") || `<div class="muted">Nessun free agent.</div>`;
  h += `</div><div class="small muted" style="margin:0 4px">Tocca la croce per togliere un giocatore già preso da un'altra squadra della lega (si ripristina in Regole).</div>`;
  $("#view").innerHTML = h;
  document.querySelectorAll("[data-far]").forEach(b => b.onclick = () => { state.faRole = b.dataset.far; state.faReplace = null; save(); render(); });
  $("#faRepl") && ($("#faRepl").onchange = e => { state.faReplace = e.target.value; save(); render(); });
  document.querySelectorAll("[data-take]").forEach(b => b.onclick = () => { state.taken = [...(state.taken || []), b.dataset.take]; save(); render(); });
}

function viewRoster() {
  const inRoster = new Set(state.roster.map(r => r.pid));
  let h = `<h2>La mia rosa <small>${state.roster.length} giocatori</small></h2><div class="card list">`;
  for (const r of ["G", "A", "C"]) {
    for (const { pid, role } of state.roster.filter(x => x.role === r)) {
      const p = data.players[pid];
      h += `<div class="it" data-pid="${pid}">${avatar(pid, p ? p.name : "?", "")}<div class="grow"><div class="nm2">${esc(p ? p.name : pid)} ${injTag(p)}</div>
        <div class="small muted">${esc(p ? p.team : "")} · media ${p ? p.avg : "-"} FPT · ${p ? p.min : "-"}'</div></div>
        <select class="mini" data-role="${pid}">${["G", "A", "C"].map(x => `<option ${x === role ? "selected" : ""}>${x}</option>`).join("")}</select>
        <button class="chip icon" data-del="${pid}" aria-label="Togli ${esc(p ? p.name : pid)} dalla rosa">${ICON_X}</button></div>`;
    }
  }
  h += `</div><h2>Aggiungi giocatore</h2><input type="search" id="add" enterkeyhint="search" autocorrect="off" autocapitalize="none" placeholder="Nome giocatore (es. Jokic)" value="${esc(state.addQ || "")}"><div class="card list" style="margin-top:8px">`;
  const q = norm(state.addQ || "");
  if (q.length >= 2) {
    const hits = Object.entries(data.players).filter(([pid, p]) => !inRoster.has(pid) && norm(p.name).includes(q)).slice(0, 12);
    h += hits.map(([pid, p]) => `<div class="it"><div class="grow">${esc(p.name)}<div class="small muted">${esc(p.team)} · ${p.pos} · media ${p.avg}</div></div>
      <button class="btn small" data-add="${pid}">Aggiungi</button></div>`).join("") || `<div class="muted">Nessun risultato</div>`;
  } else h += `<div class="muted small">Scrivi almeno 2 lettere.</div>`;
  $("#view").innerHTML = h + `</div>`;
  document.querySelectorAll("[data-role]").forEach(s => s.onchange = () => { state.roster.find(r => r.pid === s.dataset.role).role = s.value; save(); render(); });
  document.querySelectorAll("[data-del]").forEach(b => b.onclick = () => {
    const pid = b.dataset.del;
    const pn = data.players[pid] ? data.players[pid].name : "questo giocatore";
    if (!confirm(`Togliere ${pn} dalla rosa? Esce anche dalla formazione salvata.`)) return;
    state.roster = state.roster.filter(r => r.pid !== pid);
    if (state.lineup) {
      const L = state.lineup;
      L.starters = L.starters.filter(x => x !== pid); L.bench = L.bench.filter(x => x !== pid);
      if (L.sixth === pid) L.sixth = null; if (L.captain === pid) L.captain = null;
    }
    save(); render();
  });
  document.querySelectorAll("[data-add]").forEach(b => b.onclick = () => {
    const p = data.players[b.dataset.add];
    state.roster.push({ pid: b.dataset.add, role: p.pos === "F" ? "A" : p.pos });
    state.addQ = ""; save(); render();
  });
  const a = $("#add");
  a.oninput = () => { state.addQ = a.value; clearTimeout(a._t); a._t = setTimeout(() => { render(); const n = $("#add"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
}

function modelCheck() {
  const c = data.modelCheck;
  if (!c || !c.controllo) return "";
  const v = c.controllo;
  return `<h2 style="margin-left:0">Affidabilità del modello</h2>
    <div class="kv"><span>Verificato su</span><span>${v.n} prestazioni 2026-27</span></div>
    <div class="kv"><span>Errore tipico per giocatore</span><span>±${r1(v.rmse)} FPT</span></div>
    <div class="kv"><span>Con la sola media stagionale</span><span>±${r1(v.rmseMediaStagionale)} FPT</span></div>
    <div class="kv"><span>Correlazione con i punti veri</span><span>${Number(v.corr).toFixed(2)}</span></div>
    <p class="muted">Una singola partita resta molto imprevedibile: il modello serve a scegliere meglio in media, non a indovinare ogni serata.</p>`;
}

function viewSettings() {
  const S = state.settings;
  const num = (k, label, step, min, max) => `<div class="set"><div>${label}</div><input type="number" inputmode="decimal" step="${step}" min="${min}" max="${max}" data-set="${k}" value="${S[k]}"></div>`;
  const ALL = ["1-2-2", "1-3-1", "2-1-2", "2-2-1", "3-1-1"];
  let h = `<h2>Regole della lega</h2><div class="card">
    ${num("captainMult", "Moltiplicatore capitano", 0.1, 1, 3)}
    ${num("sixthMult", "6° uomo (1 = 100%)", 0.05, 0, 1)}
    ${num("benchMult", "Panchina (0.5 = 50%)", 0.05, 0, 1)}
    <div class="set"><div>Giocatori schierati<div class="small muted">5 titolari, 6° uomo e 4 in panchina: sempre 4 guardie, 4 ali e 2 centri</div></div><span>10</span></div>
    <div class="set"><div>Squadra a riposo: prende la sua media<div class="small muted">Regola ufficiale Dunkest</div></div>
      <input type="checkbox" data-chk="restAverage" ${S.restAverage ? "checked" : ""}></div></div>
    <h2>Moduli ammessi <small>guardie-ali-centri</small></h2><div class="card">${ALL.map(f =>
      `<div class="set"><div>${f}</div><input type="checkbox" data-form="${f}" ${S.formations.includes(f) ? "checked" : ""}></div>`).join("")}</div>
    ${notifyCard()}
    <h2>Dati</h2><div class="card small">
      <div class="kv"><span>Aggiornati</span><span>${esc(fmtTime(dataTime()))} (${dataAge()})</span></div>
      <div class="kv"><span>Giocatori nei dati</span><span>${Object.keys(data.players).length}</span></div>
      <div class="kv"><span>Versione app</span><span>${APP_VERSION}</span></div>
      <div class="kv"><span>Fonte</span><span>ESPN (box score, quote, infortuni)</span></div>
      <p class="muted">Punteggio: punti +1, rimb. dif. +1, rimb. off. +1,25, assist +1,5, recuperi +1,5, perse −1,5, stoppate +1,5, tiri e liberi sbagliati −1, bonus triple 3/4/5+, doppie/triple doppie +5/+10, quintetto +1, vittoria +5%.</p>
      ${modelCheck()}
      <button class="btn sec" id="reseed">Ripristina rosa e formazione iniziali</button>
      <button class="btn sec" id="retaken" style="margin-top:8px">Ripristina elenco giocatori delle altre squadre</button></div>`;
  $("#view").innerHTML = h;
  bindNotify();
  const saved = el => { const r = el.closest(".set"); r.classList.remove("ok"); void r.offsetWidth; r.classList.add("ok"); };
  document.querySelectorAll("[data-set]").forEach(i => i.onchange = () => {
    const v = parseFloat(String(i.value).replace(",", "."));
    if (isNaN(v)) { i.value = S[i.dataset.set]; return; }
    S[i.dataset.set] = Math.min(+i.max, Math.max(+i.min, v)); i.value = S[i.dataset.set];
    save(); saved(i);
  });
  document.querySelectorAll("[data-chk]").forEach(i => i.onchange = () => { S[i.dataset.chk] = i.checked; save(); saved(i); });
  document.querySelectorAll("[data-form]").forEach(i => i.onchange = () => {
    const next = ALL.filter(f => document.querySelector(`[data-form="${f}"]`).checked);
    if (!next.length) { i.checked = true; alert("Serve almeno un modulo."); return; }
    S.formations = next; save(); saved(i);
  });
  $("#retaken").onclick = () => { if (!confirm("Ripristinare l'elenco iniziale dei giocatori delle altre squadre? Le croci messe a mano in Free agent si perdono.")) return; seedTaken(); alert(`Elenco ripristinato: ${state.taken.length} giocatori.`); };
  $("#reseed").onclick = () => { if (confirm("Ripristinare la rosa iniziale?")) { seedRoster(); state.tab = "form"; render(); } };
}

// ------------------------------------------------------------------ scheda giocatore
const ESPN_TEAM = { NYK: "ny", GSW: "gs", SAS: "sa", NOP: "no", UTA: "utah", WAS: "wsh" };
const headshot = pid => `https://a.espncdn.com/i/headshots/nba/players/full/${pid}.png`;
const teamLogo = t => `https://a.espncdn.com/i/teamlogos/nba/500/${ESPN_TEAM[t] || String(t).toLowerCase()}.png`;
const r1 = x => (x == null ? "–" : Math.round(x * 10) / 10);
const initials = n => String(n).split(" ").map(w => w[0]).slice(0, 2).join("");

function factorRow(label, detail, f) {
  return `<div class="kv"><span>${label}${detail ? `<div class="small muted">${detail}</div>` : ""}</span><span class="${cls(f)}">${pct(f)}</span></div>`;
}

function openPlayer(pid) {
  const p = data.players[pid];
  if (!p) return;
  const role = (state.roster.find(r => r.pid === pid) || {}).role || (p.pos === "F" ? "A" : p.pos);
  const s = p.stats || {};
  const mine = state.roster.some(r => r.pid === pid);

  let h = `<div class="prof-head">
      <div class="prof-photo"><span>${esc(initials(p.name))}</span>
        <img src="${headshot(pid)}" alt="" onerror="this.remove()"></div>
      <div class="grow">
        <div class="prof-name" id="sheetTitle">${esc(p.name)}</div>
        <div class="row small" style="gap:6px;margin-top:4px">
          <img class="logo" src="${teamLogo(p.team)}" alt="" onerror="this.remove()">
          <span>${esc(p.team)} · ${ROLE_LABEL[role]}</span>${mine ? '<span class="tag mine">mio</span>' : ""}${injTag(p)}</div>
      </div><button class="ghost" id="close" aria-label="Chiudi">${ICON_X}</button></div>`;
  if (p.injury) h += `<div class="warn" style="margin-top:12px">${esc(p.injury.status)}: ${esc(p.injury.comment)}</div>`;

  // numeri principali
  const tile = (v, l) => `<div class="tile"><b>${v ?? "–"}</b><span>${l}</span></div>`;
  h += `<div class="tiles hero">${tile(p.avg, "FPT media")}${tile(p.minProj + "'", "minuti previsti")}${tile(Math.round(p.startP * 100) + "%", "da titolare")}</div>`;

  // andamento ultime partite
  const played = p.log.filter(l => !l.dnp);
  if (played.length) {
    const max = Math.max(...played.map(l => l.fpt), p.avg, 1);
    h += `<h2>Andamento <small>ultime ${p.log.length} partite</small></h2><div class="card pad"><div class="spark">${p.log.map(l =>
      l.dnp ? `<div class="bar dnp" title="non ha giocato"></div>`
            : `<div class="bar ${l.fpt >= p.avg ? "up" : "down"}" style="height:${Math.max(4, (100 * l.fpt) / max)}%" title="${esc(l.opp)} ${l.fpt}"></div>`).join("")}
      <div class="avgline" style="bottom:${(100 * p.avg) / max}%"></div></div>
      <div class="small muted row" style="justify-content:space-between;margin-top:6px"><span>meno recente</span><span>— media ${p.avg}</span><span>ultima</span></div></div>`;
  }

  // medie stagionali
  h += `<h2>Medie stagione <small>${p.gp} partite, ${s.gs ?? 0} da titolare</small></h2><div class="tiles">
      ${tile(s.pts, "punti")}${tile(s.reb, "rimbalzi")}${tile(s.ast, "assist")}${tile(s.stl, "recuperi")}
      ${tile(s.blk, "stoppate")}${tile(s.to, "perse")}${tile(p.min + "'", "minuti")}${tile(s.tpm, "triple")}
      ${tile(s.fgPct != null ? s.fgPct + "%" : null, "tiro dal campo")}${tile(s.tpPct != null ? s.tpPct + "%" : null, "da tre")}
      ${tile(s.ftPct != null ? s.ftPct + "%" : null, "tiri liberi")}${tile(s.oreb, "rimb. offensivi")}</div>
    <div class="card">
      <div class="kv"><span>Miglior / peggior partita</span><span>${r1(s.best)} / ${r1(s.worst)} FPT</span></div>
      <div class="kv"><span>Rendimento recente</span><span>${Number(p.rate).toFixed(2)} FPT al minuto</span></div>
      <div class="kv"><span>Variabilità</span><span>±${p.sd} FPT</span></div>
      <div class="kv"><span>Vittorie della squadra quando gioca</span><span>${s.wins ?? 0} su ${p.gp}</span></div>
      ${p.prev ? `<div class="kv"><span>Stagione scorsa${p.prev.team !== p.team ? ` (${esc(p.prev.team)})` : ""}</span><span>${p.prev.avg} FPT · ${p.prev.pts} pt ${p.prev.reb} rb ${p.prev.ast} as · ${p.prev.gp} partite</span></div>` : ""}
    </div>`;

  // proiezioni
  for (const pr of (data.projections[pid] || []).slice(0, 4)) {
    const x = pr.parts;
    h += `<h2>${fmtDate(pr.date)} ${pr.home ? "vs" : "@"} ${esc(pr.opp)} <small>${pr.exp} FPT previsti</small></h2><div class="card">
      <div class="kv"><span>Base<div class="small muted">rendimento × minuti previsti</div></span><span>${x.base}</span></div>
      ${x.absMin ? `<div class="kv"><span>Compagni assenti<div class="small muted">minuti in più previsti</div></span><span class="pos">+${x.absMin}'</span></div>` : ""}
      ${factorRow(`Difesa ${esc(pr.opp)} sul ruolo`, x.dvpRank ? `${x.dvpRank}ª su 30 per punti concessi` : "", x.dvp)}
      ${factorRow("Quote", x.teamTotal ? `punti previsti squadra: ${x.teamTotal}` : "non ancora disponibili", x.vegas)}
      ${data.params && data.params.h2h_cap === 0
        ? `<div class="kv"><span>Storico contro ${esc(pr.opp)}<div class="small muted">${x.h2hGames ? x.h2hGames.map(g => g.fpt).join(" · ") : "nessuna partita"}</div></span><span class="muted small">solo informativo</span></div>`
        : factorRow(`Storico contro ${esc(pr.opp)}`, x.h2hGames ? x.h2hGames.map(g => g.fpt).join(" · ") : "nessuna partita", x.h2h)}
      ${factorRow("Partita a senso unico", "", x.blowout)}
      ${x.b2b ? `<div class="kv"><span>Seconda partita in due giorni</span><span>sì</span></div>` : ""}
      <div class="kv"><span>Probabilità vittoria<div class="small muted">bonus +5% se vince</div></span><span>${Math.round(x.pWin * 100)}%</span></div>
      <div class="kv"><span>Disponibilità</span><span class="${x.avail < 1 ? "neg" : ""}">${Math.round(x.avail * 100)}%</span></div>
      <div class="kv"><span>Se gioca</span><span>${pr.ifPlays} FPT</span></div></div>`;
  }

  // tabellini
  h += `<h2>Ultime partite</h2><div class="card" style="overflow-x:auto"><table class="games box">
    <tr class="muted"><td>Data</td><td></td><td>Min</td><td>Pt</td><td>Rb</td><td>As</td><td>Rec</td><td>St</td><td>Pe</td><td>Tiri</td><td>FPT</td></tr>
    ${[...p.log].reverse().map(l => {
      if (l.dnp) return `<tr><td>${fmtDate(l.date)}</td><td>${l.home ? "vs" : "@"} ${esc(l.opp)}</td><td colspan="9" class="muted">non ha giocato</td></tr>`;
      const [pts, or, dr, ast, stl, blk, to, fgm, fga] = l.b || [];
      return `<tr><td>${fmtDate(l.date)}</td><td>${l.home ? "vs" : "@"} ${esc(l.opp)} <span class="${l.won ? "pos" : "neg"}">${l.won ? "V" : "S"}</span></td>
        <td>${l.min}</td><td>${pts}</td><td>${or + dr}</td><td>${ast}</td><td>${stl}</td><td>${blk}</td><td>${to}</td><td>${fgm}/${fga}</td><td>${l.fpt}</td></tr>`;
    }).join("")}</table></div>`;

  sheetReturn = document.activeElement;
  $("#sheet .sheet-body").innerHTML = h;
  $("#sheet").classList.remove("hidden");
  document.body.classList.add("locked");
  $("#sheet .sheet-body").scrollTop = 0;
  $("#close").onclick = closeSheet;
  $("#close").focus({ preventScroll: true });
}
let sheetReturn = null;
function closeSheet() {
  $("#sheet").classList.add("hidden");
  document.body.classList.remove("locked");
  if (sheetReturn && document.contains(sheetReturn)) sheetReturn.focus({ preventScroll: true });
}
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#sheet").classList.contains("hidden")) closeSheet(); });
$("#sheet").onclick = e => { if (e.target.id === "sheet") closeSheet(); };

// ------------------------------------------------------------------ avvio
// la schermata d'avvio resta almeno il tempo dell'animazione, poi sparisce appena i dati sono pronti
const splashStart = performance.now();
function hideSplash() {
  const s = $("#splash"); if (!s || s.classList.contains("out")) return;
  const min = matchMedia("(prefers-reduced-motion: reduce)").matches ? 300 : 900;
  setTimeout(() => { s.classList.add("out"); setTimeout(() => s.remove(), 300); }, Math.max(0, min - (performance.now() - splashStart)));
}

async function loadData() {
  $("#refresh").classList.add("busy");
  try {
    const r = await fetch("data.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    data = await r.json();
    state.loadError = false;
  } catch (e) {
    state.loadError = true;
    if (!data) { $("#view").innerHTML = `<div class="card pad">Non riesco a scaricare i dati: controlla la connessione. <button class="btn sec" id="retry" style="margin-top:10px">Riprova</button></div>`; $("#retry").onclick = loadData; return; }
  } finally { $("#refresh").classList.remove("busy"); hideSplash(); }
  if (!state.roster) seedRoster();
  if (!state.taken) seedTaken();
  syncNotify();
  render();
}

document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => { state.tab = b.dataset.tab; save(); window.scrollTo(0, 0); render(); });
// Su iPhone l'app sulla schermata Home resta in memoria e non ricarica il codice da sola:
// quando torni nell'app o premi aggiorna si controlla se c'è una versione nuova e, se c'è, si ricarica.
let swReg = null;
const checkUpdate = () => swReg && swReg.update().catch(() => {});
$("#refresh").onclick = () => { checkUpdate(); loadData(); };
if ("serviceWorker" in navigator) {
  const hadController = !!navigator.serviceWorker.controller; // alla prima installazione non serve ricaricare
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker.register("sw.js").then(r => { swReg = r; }).catch(() => {});
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  checkUpdate();
  if (data && Date.now() - dataTime() > 30 * 60e3) loadData(); // dati di più di mezz'ora fa: riscarica
});
render();
loadData();
