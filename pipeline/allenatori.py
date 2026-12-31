"""
Punteggio Dunkest degli allenatori (campionato globale): voti già presi e punti attesi.

Il voto dipende da scarto, supplementari e punti segnati/subiti. Lo scarto atteso viene dalle quote o,
quando mancano, dalla forza delle due squadre. Il coefficiente di difficoltà (prezzi dei due allenatori)
si applica nell'app: qui tengo separate la parte positiva (che si moltiplica) e la negativa (che si divide).
"""
import math

HOME_ADV = 2.0
SD_MARGIN = 13.0    # quanto lo scarto vero si allontana da quello atteso
SD_TOTAL = 18.0
P_OT = 0.06

WIN = (15, 18, 20, 23, 25, 28, 30, 33, 35)
LOSS = (7, 10, 13, 15, 18, 20, 23, 25, 30)


def coach_score(pts, opp, ot=False):
    """Voto dell'allenatore senza coefficiente."""
    m = pts - opp
    i = min(8, int((abs(m) - 1) // 5))
    v = (18 if m > 0 else -10) if ot else (WIN[i] if m > 0 else -LOSS[i])
    v += 5 if pts >= 120 else -3 if pts <= 95 else 0
    v += 5 if opp <= 95 else -3 if opp >= 120 else 0
    return v


def expected(margin, total):
    """(parte positiva, parte negativa, probabilità di vittoria) attese dato scarto e totale previsti."""
    pos = neg = pw = wsum = 0.0
    totals = [(total + z * SD_TOTAL, math.exp(-z * z / 2)) for z in (-2, -1.5, -1, -.5, 0, .5, 1, 1.5, 2)]
    tw = sum(w for _, w in totals)
    for m in range(-50, 51):
        if m == 0:
            continue
        w = math.exp(-((m - margin) / SD_MARGIN) ** 2 / 2)
        wsum += w
        pw += w * (m > 0)
        p_ot = min(0.5, P_OT * 4) if abs(m) <= 5 else P_OT * 0.4 if abs(m) <= 10 else 0
        for t, q in totals:
            for ot, o in ((False, 1 - p_ot), (True, p_ot)):
                s = coach_score((t + m) / 2, (t - m) / 2, ot) if o else 0
                if s > 0:
                    pos += w * q / tw * o * s
                else:
                    neg -= w * q / tw * o * s
    return pos / wsum, neg / wsum, pw / wsum


def ratings(games, rounds=60, shrink=4):
    """Forza di ogni squadra (scarto medio corretto per avversari e campo)."""
    r = {t: 0.0 for g in games for t in (g["home"], g["away"])}
    for _ in range(rounds):
        acc = {t: [0.0, 0] for t in r}
        for g in games:
            m = max(-25, min(25, g["homeScore"] - g["awayScore"])) - HOME_ADV
            for t, o, s in ((g["home"], g["away"], m), (g["away"], g["home"], -m)):
                acc[t][0] += s + r[o]
                acc[t][1] += 1
        r = {t: a / (n + shrink) for t, (a, n) in acc.items()}
    return r


def build_coaches(cur_games, games_out):
    """{squadra: {avg, games: [{gid, date, opp, final, score} | {.., pos, neg, pWin}]}}"""
    rt = ratings(cur_games)
    avg_total = sum(g["homeScore"] + g["awayScore"] for g in cur_games) / max(1, len(cur_games))
    past = {}
    for g in cur_games:
        past.setdefault(g["home"], []).append(coach_score(g["homeScore"], g["awayScore"]))
        past.setdefault(g["away"], []).append(coach_score(g["awayScore"], g["homeScore"]))
    out = {t: {"avg": round(sum(v) / len(v), 1), "games": []} for t, v in past.items()}
    for g in sorted(games_out, key=lambda g: g["utc"]):
        o = g.get("odds") or {}
        hm = o.get("homeMargin")
        if hm is None:
            hm = rt.get(g["home"], 0) - rt.get(g["away"], 0) + HOME_ADV
        for t, opp, m, a, b in ((g["home"], g["away"], hm, "homeScore", "awayScore"),
                                (g["away"], g["home"], -hm, "awayScore", "homeScore")):
            if t not in out:
                continue
            e = {"gid": g["id"], "date": g["date"], "opp": opp, "home": t == g["home"]}
            if g["status"] == "STATUS_FINAL":
                e.update({"final": True, "score": coach_score(g[a], g[b])})
            else:
                p, n, w = expected(m, o.get("ou") or avg_total)
                e.update({"pos": round(p, 1), "neg": round(n, 1), "pWin": round(w, 2)})
            out[t]["games"].append(e)
    return out
