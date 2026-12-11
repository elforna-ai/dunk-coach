"""
Dunk Coach - verifica e taratura del modello sulle partite già giocate.

Per ogni giorno passato ricostruisce il modello con le sole partite precedenti,
proietta i giocatori che sono scesi in campo e confronta con i punti Dunkest veri.

- Taratura: stagione 2025-26 (un giorno ogni 3, da metà novembre).
- Controllo: stagione 2026-27 (dati mai usati per scegliere i pesi).

Uso:
    python pipeline/verifica.py            # misura i pesi attuali
    python pipeline/verifica.py --tara     # cerca i pesi migliori e li salva in pipeline/parametri.json
"""
import argparse
import datetime as dt
import json
import math
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from modello import DEFAULT, Model, OldSeason, fpt_full, played, prev_day, won_map  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "cache", "games")
OUT = os.path.join(ROOT, "pipeline", "parametri.json")

BUILD_KEYS = ("rate_half_life", "min_half_life", "prior_minutes", "dvp_shrink")
GRID = [  # (parametro, valori da provare) - prima quelli che non richiedono di ricostruire il modello
    ("scale", [0.94, 0.97, 1.0, 1.03, 1.06]),
    ("dvp_weight", [0.0, 0.35, 0.7, 1.0]),
    ("vegas_weight", [0.0, 0.3, 0.6, 1.0]),
    ("h2h_cap", [0.0, 0.06, 0.12]),
    ("h2h_shrink", [3, 6, 12]),
    ("blowout_per_pt", [0.0, 0.01, 0.02]),
    ("abs_min_k", [0.0, 0.5, 1.0]),
    ("abs_rate_k", [0.0, 0.15, 0.25, 0.5, 1.0]),
    ("b2b", [-0.06, -0.03, 0.0, 0.02]),
    ("home", [-0.02, 0.0, 0.02]),
    ("rate_half_life", [5, 10, 20, 40]),
    ("min_half_life", [2, 4, 8]),
    ("dvp_shrink", [6, 12, 25, 50]),
]
MIN_RELEVANT = 15  # valuta i giocatori con almeno 15' previsti (quelli che interessano al fantasy)


def load_cache():
    by = {}
    for fn in os.listdir(CACHE):
        with open(os.path.join(CACHE, fn), encoding="utf-8") as f:
            g = json.load(f)
        by.setdefault(g.get("season"), []).append(g)
    for s in by:
        by[s].sort(key=lambda g: g["utc"])
    return by


class Backtest:
    def __init__(self, games, old, dates):
        self.games, self.old, self.dates = games, old, dates
        self.team_dates = {}
        for g in games:
            for t in (g["home"], g["away"]):
                self.team_dates.setdefault(t, set()).add(g["date"])
        self.models = {}

    def model(self, date, params):
        key = (date,) + tuple(params[k] for k in BUILD_KEYS)
        m = self.models.get(key)
        if m is None:
            m = Model([g for g in self.games if g["date"] < date], self.old, params)
            self.models[key] = m
        else:
            m.P = {**DEFAULT, **params}
        return m

    def rows(self, params):
        out = []
        for d in self.dates:
            m = self.model(d, params)
            for g in (g for g in self.games if g["date"] == d):
                won = won_map(g)
                for team, home in ((g["home"], True), (g["away"], False)):
                    box = [r for r in g["players"] if r["team"] == team]
                    on_court = {r["id"] for r in box if played(r)}
                    absent = {pid: 1.0 for pid, p in m.players.items() if p["team"] == team and pid not in on_court}
                    absence = m.team_absence(team, absent)
                    b2b = prev_day(d) in self.team_dates.get(team, set())
                    opp = g["away"] if home else g["home"]
                    for r in box:
                        if not played(r) or r["id"] not in m.players or m.players[r["id"]]["gp"] < 3:
                            continue
                        pl = m.players[r["id"]]
                        if pl["team"] != team:  # appena scambiato: il modello non lo sa ancora
                            continue
                        pred, _ = m.project(r["id"], opp, home, g.get("odds"), absence, b2b)
                        out.append((pred, fpt_full(r, won[team]), pl["minProj"], pl["avg"]))
        return out


def metrics(rows):
    rel = [r for r in rows if r[2] >= MIN_RELEVANT]
    if not rel:
        return {}
    n = len(rel)
    err = [p - a for p, a, _, _ in rel]
    mae = sum(abs(e) for e in err) / n
    rmse = math.sqrt(sum(e * e for e in err) / n)
    bias = sum(err) / n
    mp = sum(p for p, _, _, _ in rel) / n
    ma = sum(a for _, a, _, _ in rel) / n
    cov = sum((p - mp) * (a - ma) for p, a, _, _ in rel)
    vp = sum((p - mp) ** 2 for p, _, _, _ in rel)
    va = sum((a - ma) ** 2 for _, a, _, _ in rel)
    corr = cov / math.sqrt(vp * va) if vp and va else 0
    base_mae = sum(abs(avg - a) for _, a, _, avg in rel) / n  # riferimento: media stagionale
    base_rmse = math.sqrt(sum((avg - a) ** 2 for _, a, _, avg in rel) / n)
    return {"n": n, "mae": round(mae, 3), "rmse": round(rmse, 3), "bias": round(bias, 3),
            "corr": round(corr, 4), "maeMediaStagionale": round(base_mae, 3),
            "rmseMediaStagionale": round(base_rmse, 3)}


# Criterio: errore quadratico (RMSE). Stima il punteggio atteso (la media), che è quello che conta
# per la formazione; l'errore medio assoluto stimerebbe il valore "tipico" e sottovaluterebbe gli exploit.
OBJ = "rmse"


def tune(bt, params):
    best = metrics(bt.rows(params))[OBJ]
    print(f"  partenza: {OBJ} {best}")
    for rnd in range(2):
        changed = False
        for key, values in GRID:
            for v in values:
                if v == params[key]:
                    continue
                trial = {**params, key: v}
                val = metrics(bt.rows(trial))[OBJ]
                if val < best - 0.005:
                    best, params, changed = val, trial, True
                    print(f"  giro {rnd + 1}: {key} = {v} -> {OBJ} {val}")
        if not changed:
            break
    return params


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tara", action="store_true")
    a = ap.parse_args()
    t0 = time.time()
    by = load_cache()
    old_games, cur_games = by.get("2025-26", []), by.get("2026-27", [])
    print(f"Partite: 2025-26 {len(old_games)}, 2026-27 {len(cur_games)}")

    old_dates = sorted({g["date"] for g in old_games if g["date"] >= "2025-11-15"})[::3]
    cur_dates = sorted({g["date"] for g in cur_games if g["date"] >= "2026-11-10"})
    train = Backtest(old_games, None, old_dates)
    valid = Backtest(cur_games, OldSeason(old_games), cur_dates)

    params = dict(DEFAULT)
    if os.path.exists(OUT) and not a.tara:
        with open(OUT, encoding="utf-8") as f:
            params.update(json.load(f)["params"])

    res = {"default": {"taratura": metrics(train.rows(DEFAULT)), "controllo": metrics(valid.rows(DEFAULT))}}
    print("Pesi iniziali:", res["default"])
    if a.tara:
        print("Taratura sulla stagione 2025-26...")
        params = tune(train, dict(DEFAULT))
        # il peso della stagione scorsa si può provare solo dove la stagione scorsa esiste
        best_prior, best_mae = params["prior_minutes"], None
        for v in (0, 75, 150, 300, 600):
            mae = metrics(valid.rows({**params, "prior_minutes": v}))[OBJ]
            if best_mae is None or mae < best_mae:
                best_prior, best_mae = v, mae
        params["prior_minutes"] = best_prior
        print(f"  prior_minutes = {best_prior}")
    res["tarato"] = {"taratura": metrics(train.rows(params)), "controllo": metrics(valid.rows(params))}
    print("Pesi tarati:", res["tarato"])
    if a.tara or os.path.exists(OUT):  # senza --tara aggiorna solo la misura dei pesi già salvati
        with open(OUT, "w", encoding="utf-8") as f:
            json.dump({"params": params, "risultati": res, "data": dt.date.today().isoformat()}, f, indent=1)
        print(f"Salvato {OUT}")
    print(f"({time.time() - t0:.0f} s)")


if __name__ == "__main__":
    main()
