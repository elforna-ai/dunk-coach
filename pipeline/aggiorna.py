"""
Dunkest Coach - aggiornamento dati.

Scarica calendario, box score, quote e infortuni dalle API pubbliche di ESPN,
calcola i punti Dunkest (FPT) di ogni partita e le proiezioni per le prossime
partite, e scrive app/data.json che l'app legge.

Uso:
    python pipeline/aggiorna.py             # stagione in corso (incrementale)
    python pipeline/aggiorna.py --storico   # scarica anche la stagione scorsa (per lo storico contro le squadre)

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

# Stagioni: (etichetta, inizio, fine) in date USA
SEASONS = {
    "2026-27": (dt.date(2026, 10, 1), dt.date(2027, 4, 30)),
    "2025-26": (dt.date(2025, 10, 1), dt.date(2026, 4, 30)),
}
CURRENT = "2026-27"

# Sigle ESPN -> sigle usate da Dunkest/NBA
TEAM_FIX = {"NY": "NYK", "GS": "GSW", "SA": "SAS", "NO": "NOP", "UTAH": "UTA", "WSH": "WAS"}

# ---------------------------------------------------------------- parametri del modello
P = {
    "rate_half_life": 10,     # partite: peso della forma recente sul rendimento al minuto
    "min_half_life": 4,       # partite: peso della forma recente sui minuti
    "dvp_shrink": 12,         # partite: quanto "fidarsi" del dato difesa-per-ruolo
    "dvp_weight": 0.7,
    "vegas_weight": 0.6,
    "h2h_shrink": 6,          # partite: quanto "fidarsi" dello storico contro la squadra
    "h2h_cap": 0.12,          # massimo +-12% dallo storico
    "blowout_start": 9,       # punti di scarto atteso oltre cui i titolari giocano meno
    "blowout_per_pt": 0.01,
    "blowout_cap": 0.08,
}
AVAIL = {"Out": 0.0, "Suspension": 0.0, "Doubtful": 0.25, "Questionable": 0.5, "Day-To-Day": 0.75}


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


def pos_group(abbr):
    a = (abbr or "").upper()
    if a.startswith("C"):
        return "C"
    if "F" in a and "G" not in a:
        return "F"
    if a.startswith("F"):
        return "F"
    return "G" if "G" in a else "F"


def to_int(x):
    try:
        return int(x)
    except (TypeError, ValueError):
        return 0


# ---------------------------------------------------------------- punteggio Dunkest
def fpt_raw(s):
    """Punti Dunkest senza bonus quintetto e senza +5% vittoria."""
    reb = s["oreb"] + s["dreb"]
    v = (s["pts"] + s["dreb"] + 1.25 * s["oreb"] + 1.5 * s["ast"] + 1.5 * s["stl"]
         - 1.5 * s["to"] + 1.5 * s["blk"]
         - (s["fga"] - s["fgm"]) - (s["fta"] - s["ftm"]))
    if s["tpm"] >= 5:
        v += 5
    elif s["tpm"] in (3, 4):
        v += s["tpm"]
    tens = sum(1 for x in (s["pts"], reb, s["ast"], s["stl"], s["blk"]) if x >= 10)
    v += {2: 5, 3: 10}.get(tens, 50 if tens >= 4 else 0)
    return v


def fpt_full(s, won):
    return round((fpt_raw(s) + (1 if s["starter"] else 0)) * (1.05 if won else 1.0), 2)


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
        else:
            day = []
            for ev in get(f"{ESPN}/scoreboard?dates={d:%Y%m%d}").get("events", []):
                if ev.get("season", {}).get("type") != 2:  # solo regular season (Cup inclusa)
                    continue
                c = ev["competitions"][0]
                teams = {x["homeAway"]: x for x in c["competitors"]}
                day.append({
                    "id": ev["id"],
                    "utc": ev["date"],
                    "date": us_eastern_date(ev["date"]),
                    "status": c["status"]["type"]["name"],
                    "home": team(teams["home"]["team"]["abbreviation"]),
                    "away": team(teams["away"]["team"]["abbreviation"]),
                    "homeScore": to_int(teams["home"].get("score")),
                    "awayScore": to_int(teams["away"].get("score")),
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
    g = dict(ev)
    g["players"] = rows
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
                games.append(json.load(f))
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


# ---------------------------------------------------------------- modello
def wavg(values, weights):
    sw = sum(weights)
    return sum(v * w for v, w in zip(values, weights)) / sw if sw else 0.0


def build(cur_events, cur_games, old_games, injuries, today):
    all_games = sorted(old_games + cur_games, key=lambda g: g["utc"])
    cur_games = sorted(cur_games, key=lambda g: g["utc"])

    # ---- log per giocatore (stagione in corso)
    logs, team_games = {}, {}
    for g in cur_games:
        won = {g["home"]: g["homeScore"] > g["awayScore"], g["away"]: g["awayScore"] > g["homeScore"]}
        for t in (g["home"], g["away"]):
            team_games.setdefault(t, []).append(g["id"])
        for r in g["players"]:
            opp = g["away"] if r["team"] == g["home"] else g["home"]
            e = {"gid": g["id"], "date": g["date"], "team": r["team"], "opp": opp,
                 "home": r["team"] == g["home"], "pos": r["pos"], "dnp": bool(r.get("dnp"))}
            if not e["dnp"]:
                e.update({"min": r["min"], "starter": r["starter"], "raw": round(fpt_raw(r), 2),
                          "fpt": fpt_full(r, won[r["team"]])})
            p = logs.setdefault(r["id"], {"name": r["name"], "log": []})
            p["name"] = r["name"]
            p["log"].append(e)

    # rendimento stagionale al minuto (serve per DvP e H2H)
    def season_rate(entries):
        pl = [e for e in entries if not e["dnp"] and e["min"] > 0]
        m = sum(e["min"] for e in pl)
        return sum(e["raw"] for e in pl) / m if m >= 30 else None

    rate_season = {pid: season_rate(p["log"]) for pid, p in logs.items()}

    # ---- difesa per ruolo (DvP), basata sui residui: quanto fanno i giocatori
    #      contro questa squadra rispetto al loro rendimento normale
    dvp_acc = {}
    team_pts = {}
    for g in cur_games:
        team_pts.setdefault(g["home"], []).append(g["homeScore"])
        team_pts.setdefault(g["away"], []).append(g["awayScore"])
        for r in g["players"]:
            if r.get("dnp") or r["min"] < 8:
                continue
            rs = rate_season.get(r["id"])
            if not rs:
                continue
            opp = g["away"] if r["team"] == g["home"] else g["home"]
            pg = pos_group(r["pos"])
            a = dvp_acc.setdefault(opp, {}).setdefault(pg, [0.0, 0.0, set()])
            a[0] += fpt_raw(r)
            a[1] += rs * r["min"]
            a[2].add(g["id"])
    teams = {}
    for t, by in dvp_acc.items():
        dv = {}
        for pg, (act, exp, gids) in by.items():
            n = len(gids)
            ratio = act / exp if exp else 1
            w = n / (n + P["dvp_shrink"])
            dv[pg] = {"ratio": round(ratio, 3), "factor": round(1 + (ratio - 1) * w, 3), "games": n}
        pts = team_pts.get(t, [])
        teams[t] = {"dvp": dv, "avgPts": round(sum(pts) / len(pts), 1) if pts else None, "games": len(pts)}
    # classifica DvP (1 = concede di più)
    for pg in ("G", "F", "C"):
        ranked = sorted([t for t in teams if pg in teams[t]["dvp"]], key=lambda t: -teams[t]["dvp"][pg]["factor"])
        for i, t in enumerate(ranked):
            teams[t]["dvp"][pg]["rank"] = i + 1

    # ---- storico contro ogni squadra (stagione scorsa + in corso)
    h2h = {}
    seas_rate_old = {}
    old_logs = {}
    for g in old_games:
        for r in g["players"]:
            if r.get("dnp") or r["min"] <= 0:
                continue
            old_logs.setdefault(r["id"], []).append((g, r))
    for pid, rows in old_logs.items():
        m = sum(r["min"] for _, r in rows)
        seas_rate_old[pid] = sum(fpt_raw(r) for _, r in rows) / m if m >= 60 else None
    for g in all_games:
        for r in g["players"]:
            if r.get("dnp") or r["min"] < 5:
                continue
            base = rate_season.get(r["id"]) if g.get("season", CURRENT) == CURRENT else seas_rate_old.get(r["id"])
            if not base:
                continue
            opp = g["away"] if r["team"] == g["home"] else g["home"]
            won = (g["homeScore"] > g["awayScore"]) == (r["team"] == g["home"])
            a = h2h.setdefault(r["id"], {}).setdefault(opp, {"act": 0.0, "exp": 0.0, "games": []})
            a["act"] += fpt_raw(r)
            a["exp"] += base * r["min"]
            a["games"].append({"date": g["date"], "fpt": fpt_full(r, won), "min": r["min"]})

    # ---- profilo giocatori
    players = {}
    for pid, p in logs.items():
        log = sorted(p["log"], key=lambda e: e["date"])
        played = [e for e in log if not e["dnp"] and e["min"] > 0]
        if not played:
            continue
        cur_team = log[-1]["team"]
        rec = list(reversed(played))
        wr = [0.5 ** (k / P["rate_half_life"]) for k in range(len(rec))]
        mins = sum(e["min"] * w for e, w in zip(rec, wr))
        rate = sum(e["raw"] * w for e, w in zip(rec, wr)) / mins if mins else 0
        last10 = rec[:10]
        wm = [0.5 ** (k / P["min_half_life"]) for k in range(len(last10))]
        min_proj = wavg([e["min"] for e in last10], wm)
        start_p = wavg([1.0 if e["starter"] else 0.0 for e in last10], wm)
        # partite di squadra consecutive saltate (più recenti)
        tg = team_games.get(cur_team, [])
        my = {e["gid"]: e for e in log}
        missed = 0
        for gid in reversed(tg):
            e = my.get(gid)
            if e and not e["dnp"] and e.get("min", 0) > 0:
                break
            missed += 1
        fpts = [e["fpt"] for e in played]
        recent = [e["raw"] for e in rec[:15]]
        mean = sum(recent) / len(recent)
        sd = math.sqrt(sum((x - mean) ** 2 for x in recent) / len(recent)) if len(recent) > 1 else 0
        poss = [pos_group(e["pos"]) for e in log if e["pos"]]
        players[pid] = {
            "name": p["name"], "team": cur_team,
            "pos": max(set(poss), key=poss.count) if poss else "F",
            "gp": len(played), "avg": round(sum(fpts) / len(fpts), 1),
            "min": round(sum(e["min"] for e in played) / len(played), 1),
            "rate": round(rate, 3), "minProj": round(min_proj, 1), "startP": round(start_p, 2),
            "sd": round(sd, 1), "missed": missed,
            "log": [{"gid": e["gid"], "date": e["date"], "opp": e["opp"], "home": e["home"],
                     "fpt": e.get("fpt"), "min": e.get("min", 0), "dnp": e["dnp"]} for e in log[-12:]],
            "injury": injuries.get(pid),
        }

    # ---- partite (finestra -21 / +21 giorni) e quote
    lo = (today - dt.timedelta(days=21)).isoformat()
    hi = (today + dt.timedelta(days=21)).isoformat()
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

    # ---- proiezioni per le partite future
    by_team = {}
    for g in games_out:
        if g["status"] == "STATUS_FINAL":
            continue
        by_team.setdefault(g["home"], []).append((g, True))
        by_team.setdefault(g["away"], []).append((g, False))

    projections = {}
    for pid, pl in players.items():
        out = []
        for g, home in by_team.get(pl["team"], []):
            opp = g["away"] if home else g["home"]
            parts = {}
            # 1) base
            base = pl["rate"] * pl["minProj"]
            parts["base"] = round(base, 1)
            # 2) difesa avversaria sul ruolo
            dv = teams.get(opp, {}).get("dvp", {}).get(pl["pos"], {})
            f_dvp = dv.get("factor", 1.0)
            parts["dvp"] = round(f_dvp, 3)
            parts["dvpRank"] = dv.get("rank")
            # 3) quote: punti previsti per la squadra rispetto alla sua media
            f_vegas, margin, p_win = 1.0, 0.0, 0.5
            o = g.get("odds")
            if o:
                if "ou" in o:  # quote dei bookmaker: punti previsti per la squadra
                    my_total = o["homeTotal"] if home else o["awayTotal"]
                    avg_pts = teams.get(pl["team"], {}).get("avgPts")
                    if avg_pts:
                        f_vegas = max(0.85, min(1.15, my_total / avg_pts))
                    parts["teamTotal"] = my_total
                margin = o["homeMargin"] if home else -o["homeMargin"]
                p_win = o["pHome"] if home else 1 - o["pHome"]
                parts["winSource"] = o["source"]
            parts["vegas"] = round(f_vegas, 3)
            # 4) storico contro questa squadra
            hh = h2h.get(pid, {}).get(opp)
            f_h2h = 1.0
            if hh and hh["exp"] > 0:
                n = len(hh["games"])
                ratio = hh["act"] / hh["exp"]
                f_h2h = 1 + max(-P["h2h_cap"], min(P["h2h_cap"], (ratio - 1) * n / (n + P["h2h_shrink"])))
                parts["h2hGames"] = hh["games"][-6:]
            parts["h2h"] = round(f_h2h, 3)
            # 5) scarto atteso (partita a senso unico = meno minuti ai titolari)
            blow = 1.0
            if pl["minProj"] >= 24:
                blow = 1 - min(P["blowout_cap"], max(0.0, abs(margin) - P["blowout_start"]) * P["blowout_per_pt"])
            parts["blowout"] = round(blow, 3)
            # 6) disponibilità
            inj = pl.get("injury")
            if inj:
                avail = AVAIL.get(inj["status"], 0.75)
            elif pl["missed"] >= 3:
                avail = 0.3
            elif pl["missed"] >= 1:
                avail = 0.85
            else:
                avail = 1.0
            parts["avail"] = avail
            parts["startP"] = pl["startP"]
            parts["pWin"] = round(p_win, 3)

            f = 1 + P["dvp_weight"] * (f_dvp - 1) + P["vegas_weight"] * (f_vegas - 1) + (f_h2h - 1)
            exp_played = (base * f * blow + pl["startP"]) * (1 + 0.05 * p_win)
            out.append({"gid": g["id"], "date": g["date"], "opp": opp, "home": home,
                        "exp": round(avail * exp_played, 1), "ifPlays": round(exp_played, 1),
                        "parts": parts})
        if out:
            projections[pid] = out

    return {
        "generatedAt": dt.datetime.now().isoformat(timespec="minutes"),
        "season": CURRENT,
        "params": P,
        "teams": teams,
        "games": games_out,
        "players": players,
        "projections": projections,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--storico", action="store_true", help="scarica anche la stagione scorsa")
    ap.add_argument("--oggi", help="data di riferimento YYYY-MM-DD (per test)")
    a = ap.parse_args()
    today = dt.date.fromisoformat(a.oggi) if a.oggi else dt.date.today()

    s, e = SEASONS[CURRENT]
    cur_events, cur_games = load_games(CURRENT, s, e, today)
    old_games = []
    old_season = "2025-26"
    has_old = any(f.endswith(".json") for f in os.listdir(CACHE)) if os.path.isdir(CACHE) else False
    if a.storico:
        s2, e2 = SEASONS[old_season]
        _, old_games = load_games(old_season, s2, e2, e2)
    elif has_old:
        cur_ids = {g["id"] for g in cur_games}
        for fn in os.listdir(CACHE):
            if fn[:-5] in cur_ids:
                continue
            with open(os.path.join(CACHE, fn), encoding="utf-8") as f:
                g = json.load(f)
            if g.get("season") == old_season:
                old_games.append(g)
        if old_games:
            print(f"{old_season}: {len(old_games)} partite dallo storico in cache")

    injuries = load_injuries()
    print(f"Infortuni: {len(injuries)} giocatori in lista")
    data = build(cur_events, cur_games, old_games, injuries, today)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(f"Scritto {OUT}: {len(data['players'])} giocatori, {len(data['projections'])} con proiezioni, "
          f"{os.path.getsize(OUT) // 1024} KB")


if __name__ == "__main__":
    sys.exit(main())
