"""
Dunk Coach - modello di proiezione dei punti Dunkest (FPT).

Separato dal download così si può ricostruire "com'era il modello il giorno X"
e confrontarlo con quello che è successo davvero (vedi verifica.py).
"""
import datetime as dt
import math

# Pesi del modello. I valori sono tarati con pipeline/verifica.py sulle partite già giocate.
DEFAULT = {
    "rate_half_life": 10,     # partite: peso della forma recente sul rendimento al minuto
    "min_half_life": 4,       # partite: peso della forma recente sui minuti
    "prior_minutes": 150,     # minuti "equivalenti" della stagione scorsa mescolati al rendimento attuale
    "dvp_shrink": 12,         # partite: quanto fidarsi del dato difesa-per-ruolo
    "dvp_weight": 0.7,
    "vegas_weight": 0.6,
    "h2h_shrink": 6,          # partite: quanto fidarsi dello storico contro la squadra
    "h2h_cap": 0.12,          # massimo +-12% dallo storico
    "blowout_start": 9,       # punti di scarto atteso oltre cui i titolari giocano meno
    "blowout_per_pt": 0.01,
    "blowout_cap": 0.08,
    "abs_min_k": 0.0,         # quanta parte dei minuti dei compagni assenti viene redistribuita
    "abs_rate_k": 0.0,        # aumento di rendimento quando manca una parte della produzione della squadra
    "b2b": 0.0,               # effetto della seconda partita in due giorni
    "home": 0.0,              # effetto casa/trasferta
    "scale": 1.0,             # correzione complessiva
}

BOX_KEYS = ("pts", "fgm", "fga", "tpm", "tpa", "ftm", "fta", "oreb", "dreb", "ast", "stl", "blk", "to", "blka")

AVAIL = {"Out": 0.0, "Suspension": 0.0, "Doubtful": 0.25, "Questionable": 0.5, "Day-To-Day": 0.75}


# ---------------------------------------------------------------- punteggio Dunkest
def fpt_raw(s):
    """Punti Dunkest senza bonus quintetto e senza +5% vittoria."""
    reb = s["oreb"] + s["dreb"]
    v = (s["pts"] + s["dreb"] + 1.25 * s["oreb"] + 1.5 * s["ast"] + 1.5 * s["stl"]
         - 1.5 * s["to"] + 1.5 * s["blk"] - 0.5 * s.get("blka", 0)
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


def pos_group(abbr):
    a = (abbr or "").upper()
    if a.startswith("C"):
        return "C"
    if a.startswith("F") or ("F" in a and "G" not in a):
        return "F"
    return "G" if "G" in a else "F"


def played(r):
    return not r.get("dnp") and r.get("min", 0) > 0


def won_map(g):
    return {g["home"]: g["homeScore"] > g["awayScore"], g["away"]: g["awayScore"] > g["homeScore"]}


def opp_of(g, team):
    return g["away"] if team == g["home"] else g["home"]


# ---------------------------------------------------------------- stagione scorsa (non cambia)
class OldSeason:
    def __init__(self, games):
        rows = {}
        for g in games:
            for r in g["players"]:
                if played(r):
                    rows.setdefault(r["id"], []).append((g, r))
        self.rate, self.min, self.summary = {}, {}, {}
        for pid, rr in rows.items():
            m = sum(r["min"] for _, r in rr)
            if m >= 60:
                self.rate[pid] = sum(fpt_raw(r) for _, r in rr) / m
                self.min[pid] = m / len(rr)
            n = len(rr)
            self.summary[pid] = {
                "gp": n, "avg": round(sum(fpt_full(r, won_map(g)[r["team"]]) for g, r in rr) / n, 1),
                "min": round(m / n, 1), "pts": round(sum(r["pts"] for _, r in rr) / n, 1),
                "reb": round(sum(r["oreb"] + r["dreb"] for _, r in rr) / n, 1),
                "ast": round(sum(r["ast"] for _, r in rr) / n, 1), "team": rr[-1][1]["team"]}
        # storico contro ogni squadra
        self.h2h = {}
        for g in games:
            won = won_map(g)
            for r in g["players"]:
                if not played(r) or r["min"] < 5 or r["id"] not in self.rate:
                    continue
                a = self.h2h.setdefault(r["id"], {}).setdefault(opp_of(g, r["team"]), {"act": 0.0, "exp": 0.0, "games": []})
                a["act"] += fpt_raw(r)
                a["exp"] += self.rate[r["id"]] * r["min"]
                a["games"].append({"date": g["date"], "fpt": fpt_full(r, won[r["team"]]), "min": r["min"]})


# ---------------------------------------------------------------- modello alla data
class Model:
    """Modello costruito con le partite della stagione in corso giocate fino a una certa data."""

    def __init__(self, cur_games, old, params=None):
        self.P = {**DEFAULT, **(params or {})}
        P = self.P
        cur_games = sorted(cur_games, key=lambda g: g["utc"])
        self.old = old

        logs, team_games, team_pts = {}, {}, {}
        for g in cur_games:
            won = won_map(g)
            for t, pts in ((g["home"], g["homeScore"]), (g["away"], g["awayScore"])):
                team_games.setdefault(t, []).append(g["id"])
                team_pts.setdefault(t, []).append(pts)
            for r in g["players"]:
                e = {"gid": g["id"], "date": g["date"], "team": r["team"], "opp": opp_of(g, r["team"]),
                     "home": r["team"] == g["home"], "pos": r["pos"], "dnp": not played(r)}
                if not e["dnp"]:
                    e.update({"min": r["min"], "starter": r["starter"], "raw": fpt_raw(r),
                              "fpt": fpt_full(r, won[r["team"]]), "won": won[r["team"]],
                              "box": {k: r.get(k, 0) for k in BOX_KEYS}})
                p = logs.setdefault(r["id"], {"name": r["name"], "log": []})
                p["name"] = r["name"]
                p["log"].append(e)
        self.team_games = team_games

        # rendimento stagionale al minuto (per DvP e storico)
        rs = {}
        for pid, p in logs.items():
            pl = [e for e in p["log"] if not e["dnp"]]
            m = sum(e["min"] for e in pl)
            if m >= 30:
                rs[pid] = sum(e["raw"] for e in pl) / m
        self.rate_season = rs

        # ---- difesa per ruolo, sui residui rispetto al rendimento normale dei giocatori
        acc = {}
        for g in cur_games:
            for r in g["players"]:
                if not played(r) or r["min"] < 8 or r["id"] not in rs:
                    continue
                a = acc.setdefault(opp_of(g, r["team"]), {}).setdefault(pos_group(r["pos"]), [0.0, 0.0, set()])
                a[0] += fpt_raw(r)
                a[1] += rs[r["id"]] * r["min"]
                a[2].add(g["id"])
        teams = {}
        for t, by in acc.items():
            dv = {}
            for pg, (act, exp, gids) in by.items():
                n = len(gids)
                ratio = act / exp if exp else 1
                dv[pg] = {"ratio": round(ratio, 3), "factor": round(1 + (ratio - 1) * n / (n + P["dvp_shrink"]), 3), "games": n}
            pts = team_pts.get(t, [])
            teams[t] = {"dvp": dv, "avgPts": round(sum(pts) / len(pts), 1) if pts else None, "games": len(pts)}
        for pg in ("G", "F", "C"):
            ranked = sorted([t for t in teams if pg in teams[t]["dvp"]], key=lambda t: -teams[t]["dvp"][pg]["factor"])
            for i, t in enumerate(ranked):
                teams[t]["dvp"][pg]["rank"] = i + 1
        self.teams = teams

        # ---- storico contro ogni squadra: stagione in corso + stagione scorsa
        h2h = {}
        for g in cur_games:
            won = won_map(g)
            for r in g["players"]:
                if not played(r) or r["min"] < 5 or r["id"] not in rs:
                    continue
                a = h2h.setdefault(r["id"], {}).setdefault(opp_of(g, r["team"]), {"act": 0.0, "exp": 0.0, "games": []})
                a["act"] += fpt_raw(r)
                a["exp"] += rs[r["id"]] * r["min"]
                a["games"].append({"date": g["date"], "fpt": fpt_full(r, won[r["team"]]), "min": r["min"]})
        self.h2h = h2h

        # ---- profilo giocatori
        players = {}
        for pid, p in logs.items():
            log = sorted(p["log"], key=lambda e: e["date"])
            pl = [e for e in log if not e["dnp"]]
            if not pl:
                continue
            team = log[-1]["team"]
            rec = list(reversed(pl))
            wr = [0.5 ** (k / P["rate_half_life"]) for k in range(len(rec))]
            wmin = sum(e["min"] * w for e, w in zip(rec, wr))
            rate = sum(e["raw"] * w for e, w in zip(rec, wr)) / wmin if wmin else 0
            prior = old.rate.get(pid) if old else None
            if prior is not None and P["prior_minutes"] > 0:
                rate = (wmin * rate + P["prior_minutes"] * prior) / (wmin + P["prior_minutes"])
            last10 = rec[:10]
            wm = [0.5 ** (k / P["min_half_life"]) for k in range(len(last10))]
            min_proj = sum(e["min"] * w for e, w in zip(last10, wm)) / sum(wm)
            start_p = sum((1.0 if e["starter"] else 0.0) * w for e, w in zip(last10, wm)) / sum(wm)
            my = {e["gid"]: e for e in log}
            missed = 0
            for gid in reversed(team_games.get(team, [])):
                e = my.get(gid)
                if e and not e["dnp"]:
                    break
                missed += 1
            fpts = [e["fpt"] for e in pl]
            recent = [e["raw"] for e in rec[:15]]
            mean = sum(recent) / len(recent)
            sd = math.sqrt(sum((x - mean) ** 2 for x in recent) / len(recent)) if len(recent) > 1 else 0
            poss = [pos_group(e["pos"]) for e in log if e["pos"]]
            tot = {k: sum(e["box"][k] for e in pl) for k in BOX_KEYS}
            n = len(pl)
            stats = {k: round(tot[k] / n, 1) for k in ("pts", "ast", "stl", "blk", "to", "blka", "tpm")}
            stats["reb"] = round((tot["oreb"] + tot["dreb"]) / n, 1)
            stats["oreb"] = round(tot["oreb"] / n, 1)
            stats["fgPct"] = round(100 * tot["fgm"] / tot["fga"], 1) if tot["fga"] else None
            stats["tpPct"] = round(100 * tot["tpm"] / tot["tpa"], 1) if tot["tpa"] else None
            stats["ftPct"] = round(100 * tot["ftm"] / tot["fta"], 1) if tot["fta"] else None
            stats["gs"] = sum(1 for e in pl if e["starter"])
            stats["wins"] = sum(1 for e in pl if e["won"])
            stats["best"] = max(e["fpt"] for e in pl)
            stats["worst"] = min(e["fpt"] for e in pl)
            prev = old.summary.get(pid) if old else None
            players[pid] = {
                "name": p["name"], "team": team,
                "pos": max(set(poss), key=poss.count) if poss else "F",
                "gp": len(pl), "avg": round(sum(fpts) / len(fpts), 1),
                "min": round(sum(e["min"] for e in pl) / len(pl), 1),
                "rate": round(rate, 4), "minProj": round(min_proj, 1), "startP": round(start_p, 2),
                "sd": round(sd, 1), "missed": missed, "stats": stats, "prev": prev,
                "log": [{"gid": e["gid"], "date": e["date"], "opp": e["opp"], "home": e["home"],
                         "fpt": e.get("fpt"), "min": e.get("min", 0), "dnp": e["dnp"],
                         **({"won": e["won"], "starter": e["starter"],
                             "b": [e["box"][k] for k in ("pts", "oreb", "dreb", "ast", "stl", "blk", "to",
                                                         "fgm", "fga", "tpm", "tpa", "ftm", "fta")]}
                            if not e["dnp"] else {})} for e in log[-15:]],
            }
        self.players = players

    # ------------------------------------------------------------ assenze dei compagni
    def team_absence(self, team, absent):
        """absent: {pid: probabilità che non giochi}. Restituisce i dati per la redistribuzione.
        Conta solo chi stava giocando di recente: un'assenza lunga è già nei numeri dei compagni."""
        rot = [(pid, p) for pid, p in self.players.items() if p["team"] == team and p["minProj"] >= 8 and p["missed"] <= 2]
        tot_min = sum(p["minProj"] for _, p in rot) or 1
        tot_prod = sum(p["rate"] * p["minProj"] for _, p in rot) or 1
        out_min = out_prod = 0.0
        for pid, p in rot:
            w = absent.get(pid, 0.0) * (1.0 if p["missed"] == 0 else 0.5)
            out_min += p["minProj"] * w
            out_prod += p["rate"] * p["minProj"] * w
        return {"outMin": out_min, "availMin": max(tot_min - out_min, 1), "outShare": out_prod / tot_prod,
                "absent": absent}

    # ------------------------------------------------------------ proiezione
    def project(self, pid, opp, home, odds=None, absence=None, b2b=False):
        """Punti attesi SE il giocatore gioca, con la scomposizione dei fattori."""
        P, pl = self.P, self.players[pid]
        parts = {}
        rate, mins = pl["rate"], pl["minProj"]
        if absence and absence["outMin"] > 0:
            own = absence["absent"].get(pid, 0.0)
            out_min = absence["outMin"] - (pl["minProj"] * own if pl["missed"] == 0 else 0)
            extra = P["abs_min_k"] * max(out_min, 0) * pl["minProj"] / absence["availMin"]
            mins = min(mins + extra, 42.0)
            rate = rate * (1 + P["abs_rate_k"] * absence["outShare"])
            parts["absMin"] = round(mins - pl["minProj"], 1)
        base = rate * mins
        parts["base"] = round(pl["rate"] * pl["minProj"], 1)

        dv = self.teams.get(opp, {}).get("dvp", {}).get(pl["pos"], {})
        f_dvp = dv.get("factor", 1.0)
        parts["dvp"], parts["dvpRank"] = round(f_dvp, 3), dv.get("rank")

        f_vegas, margin, p_win = 1.0, 0.0, 0.5
        if odds:
            if "ou" in odds:
                my_total = odds["homeTotal"] if home else odds["awayTotal"]
                avg_pts = self.teams.get(pl["team"], {}).get("avgPts")
                if avg_pts:
                    f_vegas = max(0.85, min(1.15, my_total / avg_pts))
                parts["teamTotal"] = my_total
            margin = odds["homeMargin"] if home else -odds["homeMargin"]
            p_win = odds["pHome"] if home else 1 - odds["pHome"]
            parts["winSource"] = odds.get("source")
        parts["vegas"] = round(f_vegas, 3)

        f_h2h, games, act, exp = 1.0, [], 0.0, 0.0
        for src in (self.h2h.get(pid, {}).get(opp), (self.old.h2h.get(pid, {}).get(opp) if self.old else None)):
            if src:
                act += src["act"]
                exp += src["exp"]
                games += src["games"]
        if exp > 0:
            n = len(games)
            f_h2h = 1 + max(-P["h2h_cap"], min(P["h2h_cap"], (act / exp - 1) * n / (n + P["h2h_shrink"])))
            parts["h2hGames"] = sorted(games, key=lambda x: x["date"])[-6:]
        parts["h2h"] = round(f_h2h, 3)

        blow = 1.0
        if pl["minProj"] >= 24:
            blow = 1 - min(P["blowout_cap"], max(0.0, abs(margin) - P["blowout_start"]) * P["blowout_per_pt"])
        parts["blowout"] = round(blow, 3)
        parts["b2b"] = bool(b2b)
        parts["startP"], parts["pWin"] = pl["startP"], round(p_win, 3)

        f = (1 + P["dvp_weight"] * (f_dvp - 1) + P["vegas_weight"] * (f_vegas - 1) + (f_h2h - 1)
             + (P["home"] if home else -P["home"]) + (P["b2b"] if b2b else 0.0))
        if_plays = (base * f * blow * P["scale"] + pl["startP"]) * (1 + 0.05 * p_win)
        return round(if_plays, 2), parts

    # ------------------------------------------------------------ disponibilità
    @staticmethod
    def availability(pl, injury):
        if injury:
            return AVAIL.get(injury.get("status"), 0.75)
        if pl["missed"] >= 3:
            return 0.3
        if pl["missed"] >= 1:
            return 0.85
        return 1.0


def prev_day(d):
    return (dt.date.fromisoformat(d) - dt.timedelta(days=1)).isoformat()
