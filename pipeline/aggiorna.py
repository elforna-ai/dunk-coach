"""
Dunkest Coach - aggiornamento dati.

Scarica calendario, box score, quote e infortuni dalle API pubbliche di ESPN,
calcola i punti Dunkest (FPT) di ogni partita e le proiezioni per le prossime
partite, e scrive app/data.json che l'app legge.

Uso:
    python pipeline/aggiorna.py    # scarica solo le partite nuove (la prima volta anche la stagione scorsa)

Solo libreria standard di Python: nessuna installazione necessaria.
"""
import argparse
import datetime as dt
import gzip
import json
import math
import os
import statistics
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "cache", "games")
OUT = os.path.join(ROOT, "app", "data.json")

ESPN = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba"
# Dunkest: quanti turni ha ogni giornata (le date si ricavano dal calendario ESPN)
DUNKEST_ROUNDS = "https://www.dunkest.com/api/stats/dunkest/week/rounds"
DUNKEST_TABLE = "https://www.dunkest.com/api/stats/table"
DUNKEST_SEASON = 29  # 2026-27
CACHE_VERSION = 2  # 2: stoppate subite + quote di chiusura

# Stagioni: (etichetta, inizio, fine) in date USA
SEASONS = {
    "2026-27": (dt.date(2026, 10, 1), dt.date(2027, 4, 30)),
    "2025-26": (dt.date(2025, 10, 1), dt.date(2026, 4, 30)),
}
CURRENT = "2026-27"

# Sigle ESPN -> sigle usate da Dunkest/NBA
TEAM_FIX = {"NY": "NYK", "GS": "GSW", "SA": "SAS", "NO": "NOP", "UTAH": "UTA", "WSH": "WAS"}

from modello import AVAIL, DEFAULT, Model, OldSeason, prev_day  # noqa: E402


# ---------------------------------------------------------------- utilità
def get(url, retries=3):
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "dunkest-coach/0.1", "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=40) as r:
                b = r.read()
            if b[:2] == b"\x1f\x8b":
                b = gzip.decompress(b)
            return json.loads(b.decode("utf-8"))
        except Exception as e:  # noqa: BLE001
            if i == retries - 1:
                raise
            time.sleep(1.5 * (i + 1))


def team(abbr):
    return TEAM_FIX.get(abbr, abbr)


def us_eastern_date(utc_iso):
    """Data della partita nel fuso orario di New York (giornata NBA)."""
    t = dt.datetime.strptime(utc_iso.replace("Z", ""), "%Y-%m-%dT%H:%M")
    y = t.year
    # ora legale USA: dalla 2a domenica di marzo alla 1a domenica di novembre (alle 2:00 locali ~ 7:00/6:00 UTC)
    mar = dt.datetime(y, 3, 8) + dt.timedelta(days=(6 - dt.datetime(y, 3, 8).weekday()) % 7)
    nov = dt.datetime(y, 11, 1) + dt.timedelta(days=(6 - dt.datetime(y, 11, 1).weekday()) % 7)
    dst = mar + dt.timedelta(hours=7) <= t < nov + dt.timedelta(hours=6)
    return (t - dt.timedelta(hours=4 if dst else 5)).date().isoformat()


def to_int(x):
    try:
        return int(x)
    except (TypeError, ValueError):
        return 0


# ---------------------------------------------------------------- download
def scoreboard(start, end, today):
    """Calendario giorno per giorno (ESPN non accetta più intervalli). I giorni chiusi restano in cache."""
    sb_cache = os.path.join(ROOT, "cache", "scoreboard")
    os.makedirs(sb_cache, exist_ok=True)
    events = []
    d = start
    while d <= end:
        path = os.path.join(sb_cache, f"{d:%Y%m%d}.json")
        day = None
        if os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                day = json.load(f)
            if any("cupFinal" not in e for e in day):  # cache di una versione precedente
                day = None
        if day is None:
            day = []
            for ev in get(f"{ESPN}/scoreboard?dates={d:%Y%m%d}").get("events", []):
                if ev.get("season", {}).get("type") != 2:  # solo regular season (Cup inclusa)
                    continue
                c = ev["competitions"][0]
                teams = {x["homeAway"]: x for x in c["competitors"]}
                notes = " ".join(n.get("headline") or "" for n in c.get("notes") or [])
                day.append({
                    "id": ev["id"],
                    "utc": ev["date"],
                    "date": us_eastern_date(ev["date"]),
                    "status": c["status"]["type"]["name"],
                    "home": team(teams["home"]["team"]["abbreviation"]),
                    "away": team(teams["away"]["team"]["abbreviation"]),
                    "homeScore": to_int(teams["home"].get("score")),
                    "awayScore": to_int(teams["away"].get("score")),
                    # la finale della NBA Cup non vale per la regular season né per Dunkest
                    "cupFinal": "Championship" in notes,
                })
            closed = d < today - dt.timedelta(days=1) and all(
                e["status"] in ("STATUS_FINAL", "STATUS_POSTPONED", "STATUS_CANCELED") for e in day)
            if closed:
                with open(path, "w", encoding="utf-8") as f:
                    json.dump(day, f)
            time.sleep(0.15)
        events.extend(day)
        d += dt.timedelta(days=1)
    # una partita può comparire in due giorni UTC: tieni l'ultima versione
    return list({e["id"]: e for e in events}.values())


def parse_predictor(summary):
    """Riserva quando le quote non ci sono ancora: probabilità di vittoria del modello ESPN."""
    try:
        p_home = float(summary["predictor"]["homeTeam"]["gameProjection"]) / 100
    except (KeyError, TypeError, ValueError):
        return None
    p_home = min(0.99, max(0.01, p_home))
    margin = 12 * statistics.NormalDist().inv_cdf(p_home)  # scarto atteso equivalente
    return {"source": "espn", "pHome": round(p_home, 3), "homeMargin": round(margin, 1)}


def parse_odds(summary):
    pc = summary.get("pickcenter") or []
    if not pc:
        return parse_predictor(summary)
    o = pc[0]
    ou = o.get("overUnder")
    spread = o.get("spread")
    if ou is None or spread is None:
        return parse_predictor(summary)
    home_fav = bool((o.get("homeTeamOdds") or {}).get("favorite"))
    margin = abs(float(spread)) * (1 if home_fav else -1)  # margine atteso per la squadra di casa
    p_home = None
    try:
        mh = float(o["homeTeamOdds"]["moneyLine"])
        ma = float(o["awayTeamOdds"]["moneyLine"])
        imp = lambda m: 100 / (m + 100) if m > 0 else -m / (-m + 100)
        p_home = imp(mh) / (imp(mh) + imp(ma))
    except (KeyError, TypeError, ValueError):
        pass
    if p_home is None:
        p_home = 0.5 * (1 + math.erf(margin / 12 / math.sqrt(2)))
    return {"source": "quote", "ou": float(ou), "homeMargin": margin, "pHome": round(p_home, 3),
            "homeTotal": round((float(ou) + margin) / 2, 1), "awayTotal": round((float(ou) - margin) / 2, 1)}


def parse_box(summary, ev):
    rows = []
    for tb in summary.get("boxscore", {}).get("players", []):
        ab = team(tb["team"]["abbreviation"])
        st = tb["statistics"][0]
        keys = st.get("keys") or []
        for a in st.get("athletes", []):
            ath = a["athlete"]
            stats = a.get("stats") or []
            r = {"id": ath["id"], "name": ath.get("displayName"), "team": ab,
                 "pos": (ath.get("position") or {}).get("abbreviation", ""),
                 "starter": bool(a.get("starter")), "min": 0}
            if a.get("didNotPlay") or not stats:
                r["dnp"] = True
                rows.append(r)
                continue
            m = dict(zip(keys, stats))

            def pair(k):
                x = m.get(k, "0-0").split("-")
                return to_int(x[0]), to_int(x[1]) if len(x) > 1 else 0
            fgm, fga = pair("fieldGoalsMade-fieldGoalsAttempted")
            tpm, tpa = pair("threePointFieldGoalsMade-threePointFieldGoalsAttempted")
            ftm, fta = pair("freeThrowsMade-freeThrowsAttempted")
            r.update({"min": to_int(m.get("minutes")), "pts": to_int(m.get("points")),
                      "fgm": fgm, "fga": fga, "tpm": tpm, "tpa": tpa, "ftm": ftm, "fta": fta,
                      "oreb": to_int(m.get("offensiveRebounds")), "dreb": to_int(m.get("defensiveRebounds")),
                      "ast": to_int(m.get("assists")), "stl": to_int(m.get("steals")),
                      "blk": to_int(m.get("blocks")), "to": to_int(m.get("turnovers")),
                      "pf": to_int(m.get("fouls"))})
            if r["min"] == 0 and r["pts"] == 0 and r["fga"] == 0:
                r["dnp"] = True
            rows.append(r)
    # stoppate subite: nella cronaca "X blocks Y's shot" il primo partecipante è chi tira
    blka = {}
    for pl in summary.get("plays", []):
        if " blocks " in (pl.get("text") or ""):
            parts = pl.get("participants") or []
            if parts:
                sid = parts[0].get("athlete", {}).get("id")
                if sid:
                    blka[sid] = blka.get(sid, 0) + 1
    for r in rows:
        if not r.get("dnp"):
            r["blka"] = blka.get(r["id"], 0)
    g = dict(ev)
    g["players"] = rows
    g["odds"] = parse_odds(summary)  # quote di chiusura: servono per verificare il modello
    g["v"] = CACHE_VERSION
    return g


def load_games(season, start, end, today):
    os.makedirs(CACHE, exist_ok=True)
    evs = scoreboard(start, min(end, today + dt.timedelta(days=21)), today)
    final = [e for e in evs if e["status"] == "STATUS_FINAL"]
    games, new = [], 0
    for i, e in enumerate(final):
        path = os.path.join(CACHE, f"{e['id']}.json")
        if os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                g = json.load(f)
            if g.get("v") == CACHE_VERSION:
                games.append(g)
                continue
        try:
            g = parse_box(get(f"{ESPN}/summary?event={e['id']}"), e)
        except Exception as ex:  # noqa: BLE001
            print(f"  ! partita {e['id']} saltata: {ex}")
            continue
        g["season"] = season
        with open(path, "w", encoding="utf-8") as f:
            json.dump(g, f, separators=(",", ":"))
        games.append(g)
        new += 1
        if new % 25 == 0:
            print(f"  {season}: {new} nuove partite scaricate...")
        time.sleep(0.25)
    print(f"{season}: {len(games)} partite giocate ({new} nuove)")
    return evs, games


def load_injuries():
    out = {}
    try:
        d = get(f"{ESPN}/injuries")
    except Exception as ex:  # noqa: BLE001
        print(f"  ! infortuni non disponibili: {ex}")
        return out
    for t in d.get("injuries", []):
        for i in t.get("injuries", []):
            ath = i.get("athlete", {})
            pid = None
            for l in ath.get("links", []):
                h = l.get("href", "")
                if "/id/" in h:
                    pid = h.split("/id/")[1].split("/")[0]
                    break
            if pid:
                out[pid] = {"status": i.get("status"), "comment": i.get("shortComment") or "",
                            "date": (i.get("date") or "")[:10]}
    return out


# ---------------------------------------------------------------- giornate Dunkest
def dunkest_rounds(week, cache, cached_ok):
    """Numero di turni della giornata `week` secondo Dunkest (in cache per le giornate passate)."""
    key = str(week)
    if cached_ok and key in cache:
        return cache[key]
    try:
        n = len(get(f"{DUNKEST_ROUNDS}?season_id={DUNKEST_SEASON}&week_number={week}"))
    except Exception as ex:  # noqa: BLE001
        print(f"  ! turni della giornata {week} non disponibili: {ex}")
        return cache.get(key)
    if n:
        cache[key] = n
    return n or None


def build_giornate(cur_events, today):
    """
    Giornate e turni come li fa Dunkest, ricavati da due regole verificate su G1-G20 (2026-27):
    - ogni turno è un giorno di partite (date USA), uno dopo l'altro, saltando i giorni senza partite
      e la finale della NBA Cup; Dunkest dice solo quanti turni ha ogni giornata;
    - in una giornata ogni squadra conta una volta sola: vale la sua prima partita. Una partita tra
      due squadre che hanno già giocato non fa parte della giornata; se ne ha già giocato una sola,
      conta solo per l'altra (nell'app Dunkest la squadra che ha già giocato è in grigio).
    Una squadra che non gioca in nessun turno è "a riposo".
    """
    path = os.path.join(ROOT, "cache", "dunkest_rounds.json")
    cache = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            cache = json.load(f)
    days = {}
    for e in cur_events:
        if e.get("cupFinal") or e["status"] in ("STATUS_POSTPONED", "STATUS_CANCELED"):
            continue
        days.setdefault(e["date"], []).append(e)
    seq = sorted(days)
    all_teams = {t for e in cur_events for t in (e["home"], e["away"])}
    horizon = (today + dt.timedelta(days=14)).isoformat()
    old = (today - dt.timedelta(days=3)).isoformat()
    giornate, i, week = [], 0, 1
    while i < len(seq) and seq[i] <= horizon:
        n = dunkest_rounds(week, cache, cached_ok=seq[i] < old)
        if not n:
            break
        played, rounds = set(), []
        for t, d in enumerate(seq[i:i + n], 1):
            games = []
            for e in sorted(days[d], key=lambda x: x["utc"]):
                counts = [x for x in (e["away"], e["home"]) if x not in played]
                if counts:
                    games.append({"id": e["id"], "counts": counts})
            for g in games:
                played.update(g["counts"])
            rounds.append({"t": t, "date": d, "games": games})
        complete = len(rounds) == n  # il calendario ESPN scaricato copre tutti i turni
        giornate.append({"n": week, "rounds": rounds, "complete": complete,
                         "resting": sorted(all_teams - played) if complete else []})
        i += n
        week += 1
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(cache, f)
    return giornate


def check_giornate(giornate, today):
    """Controllo: le squadre del T1 dell'ultima giornata giocata devono essere quelle che Dunkest conta."""
    done = [g for g in giornate if g["complete"] and g["rounds"][-1]["date"] < today.isoformat()]
    if not done:
        return None
    g = done[-1]
    r = g["rounds"][0]
    q = "&".join([f"season_id={DUNKEST_SEASON}", "mode=dunkest", "stats_type=tot", f"weeks[]={g['n']}", "rounds[]=1"]
                 + [f"teams[]={k}" for k in range(1, 31)] + [f"positions[]={k}" for k in (1, 2, 3)]
                 + ["min_cr=4", "max_cr=35", "sort_by=pdk", "sort_order=desc"])
    try:
        rows = get(f"{DUNKEST_TABLE}?{q}")
    except Exception as ex:  # noqa: BLE001
        print(f"  ! controllo giornate non riuscito: {ex}")
        return None
    actual = {x["team_code"] for x in rows}
    mine = {t for x in r["games"] for t in x["counts"]}
    # i giocatori scambiati compaiono con la squadra nuova: qualche squadra in più è normale
    ok = bool(actual) and mine <= actual and len(actual - mine) <= 4
    print(f"Controllo giornate: G{g['n']} T1 {r['date']} {'ok' if ok else 'DIVERSO da Dunkest'}")
    return {"n": g["n"], "date": r["date"], "ok": ok}


# ---------------------------------------------------------------- proiezioni
def load_params():
    """Pesi tarati da verifica.py (se presenti) e l'esito della verifica."""
    path = os.path.join(ROOT, "pipeline", "parametri.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            saved = json.load(f)
        return {**DEFAULT, **saved.get("params", {})}, saved.get("risultati", {}).get("tarato")
    return dict(DEFAULT), None


def build(cur_events, cur_games, old_games, injuries, today, params, check=None, giornate=None, gcheck=None):
    old = OldSeason(old_games) if old_games else None
    m = Model(cur_games, old, params)
    for pid, p in m.players.items():
        p["injury"] = injuries.get(pid)

    # ---- partite (finestra -21 / +14 giorni: l'app mostra al massimo 12 giorni avanti) e quote
    lo = (today - dt.timedelta(days=21)).isoformat()
    hi = (today + dt.timedelta(days=14)).isoformat()
    games_out = []
    for e in cur_events:
        if not (lo <= e["date"] <= hi):
            continue
        g = {k: e[k] for k in ("id", "utc", "date", "status", "home", "away", "homeScore", "awayScore")}
        if e["status"] != "STATUS_FINAL" and e["date"] <= (today + dt.timedelta(days=7)).isoformat():
            try:
                g["odds"] = parse_odds(get(f"{ESPN}/summary?event={e['id']}"))
                time.sleep(0.2)
            except Exception:  # noqa: BLE001
                g["odds"] = None
        games_out.append(g)

    team_dates = {}
    for e in cur_events:
        for t in (e["home"], e["away"]):
            team_dates.setdefault(t, set()).add(e["date"])

    # ---- compagni assenti per infortunio, per squadra
    absences = {}
    for t in {p["team"] for p in m.players.values()}:
        absent = {pid: 1 - AVAIL.get(p["injury"]["status"], 0.75)
                  for pid, p in m.players.items() if p["team"] == t and p.get("injury")}
        absences[t] = m.team_absence(t, absent)

    by_team = {}
    for g in games_out:
        if g["status"] == "STATUS_FINAL":
            continue
        by_team.setdefault(g["home"], []).append((g, True))
        by_team.setdefault(g["away"], []).append((g, False))

    projections = {}
    for pid, pl in m.players.items():
        out = []
        for g, home in sorted(by_team.get(pl["team"], []), key=lambda x: x[0]["utc"]):
            opp = g["away"] if home else g["home"]
            b2b = prev_day(g["date"]) in team_dates.get(pl["team"], set())
            if_plays, parts = m.project(pid, opp, home, g.get("odds"), absences.get(pl["team"]), b2b)
            avail = Model.availability(pl, pl.get("injury"))
            parts["avail"] = avail
            pr = {"gid": g["id"], "date": g["date"], "opp": opp, "home": home,
                  "exp": round(avail * if_plays, 1), "ifPlays": round(if_plays, 1)}
            # il dettaglio del calcolo serve solo alla scheda giocatore (prime 4 partite):
            # oltre si omette per alleggerire il file che l'iPhone scarica
            if len(out) < 4:
                pr["parts"] = parts
            out.append(pr)
        if out:
            projections[pid] = out

    return {
        "generatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "season": CURRENT,
        "params": m.P,
        "modelCheck": check,
        "teams": m.teams,
        "games": games_out,
        "giornate": [g for g in (giornate or []) if g["rounds"][-1]["date"] >= lo],
        "giornateCheck": gcheck,
        "players": m.players,
        "projections": projections,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--oggi", help="data di riferimento YYYY-MM-DD (per test)")
    a = ap.parse_args()
    today = dt.date.fromisoformat(a.oggi) if a.oggi else dt.date.today()

    s, e = SEASONS[CURRENT]
    cur_events, cur_games = load_games(CURRENT, s, e, today)
    # stagione scorsa: serve per il rendimento di partenza e i profili.
    # La prima volta si scarica (~10 minuti), poi si legge dalla cache.
    s2, e2 = SEASONS["2025-26"]
    _, old_games = load_games("2025-26", s2, e2, e2)

    injuries = load_injuries()
    print(f"Infortuni: {len(injuries)} giocatori in lista")
    params, check = load_params()
    giornate = build_giornate(cur_events, today)
    gcheck = check_giornate(giornate, today)
    cur = next((g for g in giornate if g["rounds"][-1]["date"] >= today.isoformat()), None)
    if cur:
        print(f"Giornata {cur['n']}: " + ", ".join(f"T{r['t']} {r['date']} ({len(r['games'])} partite)" for r in cur["rounds"]))
    data = build(cur_events, cur_games, old_games, injuries, today, params, check, giornate, gcheck)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(f"Scritto {OUT}: {len(data['players'])} giocatori, {len(data['projections'])} con proiezioni, "
          f"{os.path.getsize(OUT) // 1024} KB")


if __name__ == "__main__":
    sys.exit(main())
