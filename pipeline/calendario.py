"""
Calendario Dunkest: quali date NBA formano ogni giornata (G) e ogni turno (T).

Dunkest non pubblica le date dei turni futuri in un formato leggibile, ma pubblica:
  - quanti turni ha ogni giornata, anche futura  (api/stats/dunkest/week/rounds)
  - le statistiche di ogni turno già giocato     (api/stats/table con weeks/rounds)

Per le giornate giocate ricavo la data di ogni turno confrontando le squadre che
hanno giocato in quel turno con il calendario NBA (dato verificato).
Per le giornate future prendo i giorni di partite successivi, uno per turno,
nell'ordine: è la regola che torna su tutte le giornate passate. Unica eccezione
vista: la finale di NBA Cup (11/12/2026, una sola partita) che Dunkest non conta.
"""
import datetime as dt
import json
import time
import urllib.request

API = "https://www.dunkest.com/api"
SEASON_ID = 29  # NBA 2026-27 su Dunkest
UA = "Mozilla/5.0 (compatible; dunk-coach)"
TEAMS_Q = "".join(f"&teams%5B{i}%5D={i + 1}" for i in range(30))
POS_Q = "&positions%5B0%5D=1&positions%5B1%5D=2&positions%5B2%5D=3"


def _get(url):
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception:  # noqa: BLE001
            if i == 2:
                raise
            time.sleep(1.5 * (i + 1))


def rounds_in_week(week):
    return len(_get(f"{API}/stats/dunkest/week/rounds?season_id={SEASON_ID}&week_number={week}") or [])


def teams_in_round(week, rnd):
    rows = _get(f"{API}/stats/table?season_id={SEASON_ID}&mode=dunkest&stats_type=tot"
                f"&weeks%5B0%5D={week}&rounds%5B0%5D={rnd}{TEAMS_Q}{POS_Q}"
                f"&min_cr=0&max_cr=100&sort_by=pdk&sort_order=desc&iframe=yes") or []
    time.sleep(0.2)
    return {r["team_code"] for r in rows}


def is_cup_final(day_games):
    """Giorni con la sola finale di NBA Cup: per Dunkest non fanno parte di nessun turno."""
    notes = [(g.get("note") or "").lower() for g in day_games]
    return bool(day_games) and all("cup" in n and ("final" in n or "championship" in n) for n in notes)


def last_played_week(hi=60):
    """L'ultima giornata con almeno un turno giocato (ricerca binaria sulle statistiche)."""
    lo, best = 1, 0
    while lo <= hi:
        mid = (lo + hi) // 2
        if rounds_in_week(mid) and teams_in_round(mid, 1):
            best, lo = mid, mid + 1
        else:
            hi = mid - 1
    return best


def build_calendar(events, today, ahead=6):
    """events: partite della stagione [{date, home, away, note?}]. today: data USA.
    Restituisce [{week, turns:[date], verified:[bool]}] dalla giornata scorsa a `ahead` giornate avanti."""
    by_date = {}
    for e in events:
        by_date.setdefault(e["date"], []).append(e)
    teams_on = {d: {t for g in gs for t in (g["home"], g["away"])} for d, gs in by_date.items()}
    recent = sorted(d for d in teams_on if (today - dt.timedelta(days=20)).isoformat() <= d <= today.isoformat())
    jac = lambda a, b: len(a & b) / len(a | b)  # noqa: E731

    def map_week(week, after=None):
        """Date dei turni già giocati di una giornata. Il primo turno: il giorno che combacia meglio
        (o il primo dopo `after`); i successivi: il primo giorno dopo il turno prima con quelle squadre."""
        dates, n = [], rounds_in_week(week)
        for r in range(1, n + 1):
            teams = teams_in_round(week, r)
            if not teams:
                break
            prev = dates[-1] if dates else after
            cands = [d for d in recent if prev is None or d > prev]
            if prev is None:
                d = max(cands, key=lambda d: jac(teams, teams_on[d]), default=None)
                d = d if d and jac(teams, teams_on[d]) >= 0.6 else None
            else:
                d = next((d for d in cands if len(teams & teams_on[d]) >= 0.9 * len(teams)), None)
            if not d:
                break
            dates.append(d)
        return dates, n

    cur = last_played_week()
    if not cur:
        raise RuntimeError("nessuna giornata giocata trovata")
    prev_dates, prev_n = map_week(cur - 1) if cur > 1 else ([], 0)
    if prev_n and len(prev_dates) < prev_n:
        raise RuntimeError(f"G{cur - 1}: date dei turni non riconosciute")
    cur_dates, cur_n = map_week(cur, prev_dates[-1] if prev_dates else None)
    out = []
    if prev_dates:
        out.append({"week": cur - 1, "turns": prev_dates, "verified": [True] * len(prev_dates)})

    # turni non ancora giocati: un giorno di partite per turno, in ordine
    last = cur_dates[-1] if cur_dates else prev_dates[-1]
    counting = [d for d in sorted(by_date) if d > last and not is_cup_final(by_date[d])]
    i = 0
    for w in range(cur, cur + ahead + 1):
        n = cur_n if w == cur else rounds_in_week(w)
        if not n:
            break
        known = cur_dates if w == cur else []
        fill = counting[i:i + n - len(known)]
        i += len(fill)
        if len(known) + len(fill) < n:  # calendario NBA non ancora abbastanza avanti
            break
        out.append({"week": w, "turns": known + fill, "verified": [True] * len(known) + [False] * len(fill)})
    return out
