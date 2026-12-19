"""
Dunk Coach - avvisi infortuni sul telefono (ntfy).

Controlla la lista infortuni ESPN e, se un giocatore della tua formazione schierata
(o della rosa, se non ne hai segnata una) è Out / Day-To-Day e la sua squadra gioca
nelle prossime ore, ti manda una notifica con l'app ntfy.

Da dove sa chi hai in rosa: l'app, quando cambi rosa o formazione, pubblica un messaggio
sul canale ntfy "<canale>-rosa". Qui si legge l'ultimo e si tiene una copia
(nella cache di GitHub Actions, insieme agli avvisi già mandati, per non ripeterli).

Uso:
    NTFY_TOPIC=dunkcoach-xxxx python pipeline/notifiche.py            # controlla e manda
    NTFY_TOPIC=dunkcoach-xxxx python pipeline/notifiche.py --prova    # solo stampa, non manda

Solo libreria standard di Python.
"""
import argparse
import datetime as dt
import json
import os
import sys
import urllib.request
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE = os.path.join(ROOT, "stato-notifiche", "stato.json")
NTFY = os.environ.get("NTFY_SERVER", "https://ntfy.sh").rstrip("/")
APP_URL = "https://elforna-ai.github.io/dunk-coach/"
ROME = ZoneInfo("Europe/Rome")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from aggiorna import ESPN, get, team, us_eastern_date  # noqa: E402

NOT_PLAYING = {"Out", "Suspension", "Doubtful"}  # quasi certamente non gioca
WINDOW_H = 36       # si guarda solo la prossima partita, se è entro 36 ore
REMIND_MIN = 75     # promemoria se è ancora in dubbio a poco più di un'ora dalla palla a due
KEEP_DAYS = 4       # dopo quanti giorni si dimenticano gli avvisi mandati


# ---------------------------------------------------------------- dati
def fetch_injuries():
    """{pid: {status, comment}} dalla lista infortuni ESPN."""
    out = {}
    for t in get(f"{ESPN}/injuries").get("injuries", []):
        for i in t.get("injuries", []):
            ath = i.get("athlete", {})
            for l in ath.get("links", []):
                h = l.get("href", "")
                if "/id/" in h:
                    out[h.split("/id/")[1].split("/")[0]] = {
                        "status": i.get("status") or "?", "comment": i.get("shortComment") or ""}
                    break
    return out


def fetch_games(now):
    """Partite di oggi e domani (date USA): [{id, utc, home, away, started}]."""
    today = dt.date.fromisoformat(us_eastern_date(now.strftime("%Y-%m-%dT%H:%M")))
    games = {}
    for d in (today, today + dt.timedelta(days=1)):
        for ev in get(f"{ESPN}/scoreboard?dates={d:%Y%m%d}").get("events", []):
            c = ev["competitions"][0]
            teams = {x["homeAway"]: team(x["team"]["abbreviation"]) for x in c["competitors"]}
            games[ev["id"]] = {"id": ev["id"], "utc": ev["date"], "home": teams["home"], "away": teams["away"],
                               "started": c["status"]["type"]["state"] != "pre"}
    return list(games.values())


def ntfy_poll_config(topic):
    """L'ultima rosa che l'app ha pubblicato su <canale>-rosa (ntfy la tiene 12 ore)."""
    req = urllib.request.Request(f"{NTFY}/{topic}-rosa/json?poll=1&since=all",
                                 headers={"User-Agent": "dunk-coach"})
    with urllib.request.urlopen(req, timeout=30) as r:
        lines = r.read().decode("utf-8").splitlines()
    best = None
    for line in lines:
        try:
            m = json.loads(line)
            if m.get("event") != "message":
                continue
            cfg = json.loads(m.get("message") or "")
        except (ValueError, TypeError):
            continue
        if isinstance(cfg, dict) and cfg.get("roster") and (best is None or cfg.get("t", 0) >= best.get("t", 0)):
            best = cfg
    return best


def ntfy_send(topic, msg):
    body = {"topic": topic, "click": APP_URL, **msg}
    req = urllib.request.Request(NTFY + "/", data=json.dumps(body).encode("utf-8"), method="POST",
                                 headers={"User-Agent": "dunk-coach", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        r.read()


# ---------------------------------------------------------------- logica
def parse_utc(s):
    return dt.datetime.strptime(s.replace("Z", ""), "%Y-%m-%dT%H:%M").replace(tzinfo=dt.timezone.utc)


def when_text(start, now):
    """'oggi alle 19:00', 'stanotte alle 01:30', 'domani alle 20:00' (ora italiana)."""
    s, n = start.astimezone(ROME), now.astimezone(ROME)
    days = (s.date() - n.date()).days
    hh = s.strftime("%H:%M")
    if s.hour < 7 and (days == 1 or (days == 0 and n.hour < 7)):
        return f"stanotte alle {hh}"
    if days == 0:
        return f"oggi alle {hh}"
    if days == 1:
        return f"domani alle {hh}"
    return s.strftime("%d/%m alle %H:%M")


def slots(cfg):
    """{pid: posto} con posto tra cap, S, 6, B; vuoto se non c'è una formazione segnata."""
    L = cfg.get("lineup") or {}
    out = {}
    for pid in L.get("bench") or []:
        out[pid] = "B"
    if L.get("sixth"):
        out[L["sixth"]] = "6"
    for pid in L.get("starters") or []:
        out[pid] = "S"
    if L.get("captain") in out:
        out[L["captain"]] = "cap"
    return out


SLOT_TEXT = {"cap": "Titolare e capitano", "S": "Titolare", "6": "Sesto uomo", "B": "In panchina", "T": "In rosa"}


def decide(cfg, injuries, games, sent, now):
    """Restituisce (messaggi da mandare, avvisi aggiornati). sent: {chiave: {s: stato, t: iso}}."""
    roster = {r["pid"]: r for r in cfg.get("roster", [])}
    pos = slots(cfg)
    watched = list(pos) if pos else list(roster)

    next_game = {}  # squadra -> prossima partita non iniziata entro la finestra
    for g in sorted(games, key=lambda g: g["utc"]):
        start = parse_utc(g["utc"])
        if g["started"] or start <= now or start > now + dt.timedelta(hours=WINDOW_H):
            continue
        for t in (g["home"], g["away"]):
            next_game.setdefault(t, g)

    def plays(pid):
        r = roster.get(pid)
        return r and next_game.get(r.get("team"))

    def sub_hint(pid):
        """Chi può entrare al suo posto: stessa posizione, gioca nella finestra, non è fuori."""
        r = roster[pid]
        here = pos.get(pid, "T")
        pool = [p for p, s in pos.items() if s == "B"] if here in ("cap", "S", "6") else \
               [p for p in roster if p not in pos] if here == "B" else []
        ok = [roster[p]["name"] for p in pool if p in roster and roster[p].get("role") == r.get("role") and p != pid
              and plays(p) and (injuries.get(p) or {}).get("status") not in NOT_PLAYING]
        if not ok:
            return ""
        where = "in panchina" if here != "B" else "in tribuna"
        return f"\nCambio possibile {where}: {', '.join(ok[:2])} ({r.get('role')})."

    msgs, stamp = [], now.strftime("%Y-%m-%dT%H:%MZ")
    for pid in watched:
        r, g = roster.get(pid), plays(pid)
        if not r or not g:
            continue
        start = parse_utc(g["utc"])
        home = g["home"] == r["team"]
        match = f"{r['team']} {'vs' if home else '@'} {g['away'] if home else g['home']} {when_text(start, now)}"
        here = pos.get(pid, "T")
        name = r["name"].split(" ", 1)[-1]
        inj = injuries.get(pid)
        key = f"{pid}:{g['id']}"
        prev = (sent.get(key) or {}).get("s")
        n0 = len(msgs)
        if inj and inj["status"] != prev:
            out = inj["status"] in NOT_PLAYING
            msgs.append({
                "title": f"{name}: {inj['status']}" + (" - non dovrebbe giocare" if out else " - in dubbio"),
                "message": f"{SLOT_TEXT[here]} · {match}.\n{inj['comment']}".strip() + sub_hint(pid),
                "priority": 4 if here in ("cap", "S", "6") else 3,
                "tags": ["rotating_light" if out else "warning"],
            })
            sent[key] = {"s": inj["status"], "t": stamp}
        elif not inj and prev and prev != "ok":
            msgs.append({
                "title": f"{name}: non è più nella lista infortuni",
                "message": f"{SLOT_TEXT[here]} · {match}. Dovrebbe giocare: controlla se rimetterlo in formazione.",
                "priority": 3, "tags": ["white_check_mark"],
            })
            sent[key] = {"s": "ok", "t": stamp}
        mins = (start - now).total_seconds() / 60
        if inj and inj["status"] not in NOT_PLAYING and mins <= REMIND_MIN and not sent.get(key + ":r"):
            if len(msgs) == n0:  # se l'avviso è appena partito, il promemoria non serve
                msgs.append({
                    "title": f"Tra {round(mins)} minuti: {name} ancora {inj['status']}",
                    "message": f"{SLOT_TEXT[here]} · {match}. Le formazioni ufficiali escono 30 minuti prima: "
                               f"se non è sicuro, valuta il cambio." + sub_hint(pid),
                    "priority": 4 if here in ("cap", "S", "6") else 3, "tags": ["alarm_clock"],
                })
            sent[key + ":r"] = {"s": "r", "t": stamp}

    old = (now - dt.timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%dT%H:%MZ")
    sent = {k: v for k, v in sent.items() if v.get("t", "") >= old}
    return msgs, sent


# ---------------------------------------------------------------- avvio
def read_topic():
    """Il canale scritto in pipeline/notifiche.json (in alternativa al secret NTFY_TOPIC)."""
    path = os.path.join(ROOT, "pipeline", "notifiche.json")
    if not os.path.exists(path):
        return ""
    with open(path, encoding="utf-8") as f:
        return (json.load(f).get("canale") or "").strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--prova", action="store_true", help="stampa gli avvisi senza mandarli né salvarli")
    a = ap.parse_args()
    topic = os.environ.get("NTFY_TOPIC", "").strip() or read_topic()
    if not topic:
        print("Nessun canale ntfy (secret NTFY_TOPIC o pipeline/notifiche.json): notifiche spente.")
        return 0

    state = {}
    if os.path.exists(STATE):
        with open(STATE, encoding="utf-8") as f:
            state = json.load(f)
    try:
        cfg = ntfy_poll_config(topic)
    except Exception as e:  # noqa: BLE001
        print(f"  ! rosa non letta da ntfy ({e}): uso l'ultima salvata")
        cfg = None
    if cfg and cfg.get("t", 0) >= (state.get("config") or {}).get("t", 0):
        state["config"] = cfg
    cfg = state.get("config")
    if not cfg:
        print("Nessuna rosa ricevuta dall'app: aprila e attiva le notifiche in Regole.")
        return 0

    now = dt.datetime.now(dt.timezone.utc)
    msgs, state["sent"] = decide(cfg, fetch_injuries(), fetch_games(now), state.get("sent", {}), now)
    print(f"Rosa del {dt.datetime.fromtimestamp(cfg.get('t', 0) / 1000, ROME):%d/%m %H:%M}, "
          f"{len(cfg['roster'])} giocatori: {len(msgs)} avvisi")
    for m in msgs:
        print(f"  - {m['title']} | {m['message']}")
        if not a.prova:
            ntfy_send(topic, m)
    if not a.prova:
        os.makedirs(os.path.dirname(STATE), exist_ok=True)
        with open(STATE, "w", encoding="utf-8") as f:
            json.dump(state, f, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
