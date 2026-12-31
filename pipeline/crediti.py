"""
Quotazioni Dunkest (campionato globale): crediti, ruolo ufficiale e andamento del prezzo di ogni giocatore.

Fonte: api/stats/table di Dunkest. "cr" è la quotazione attuale, "plus" la somma delle variazioni
nelle giornate richieste. I giocatori si abbinano a quelli ESPN per nome (e squadra se serve).
Le quotazioni degli allenatori Dunkest non le pubblica: si scrivono a mano nell'app.
"""
import re
import unicodedata

import calendario as cal

ROLE = {"G": "G", "F": "A", "C": "C"}
SUFFIX = {"jr", "sr", "ii", "iii", "iv", "v"}


def norm(name):
    s = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode().lower()
    return " ".join(w for w in re.sub(r"[^a-z ]", "", s.replace("-", " ")).split() if w not in SUFFIX)


def _table(weeks):
    q = "".join(f"&weeks%5B{i}%5D={w}" for i, w in enumerate(weeks))
    q += "".join(f"&rounds%5B{i}%5D={r}" for i, r in enumerate((1, 2, 3, 4)))
    return cal._get(f"{cal.API}/stats/table?season_id={cal.SEASON_ID}&mode=dunkest&stats_type=tot{q}"
                    f"{cal.TEAMS_Q}{cal.POS_Q}&min_cr=0&max_cr=100&sort_by=pdk&sort_order=desc&iframe=yes") or []


def match(rows, players):
    """Abbina le righe Dunkest ai giocatori ESPN. Restituisce ({pid: riga}, [righe non trovate])."""
    by_name, by_last = {}, {}
    for pid, p in players.items():
        n = norm(p["name"])
        by_name.setdefault(n, []).append(pid)
        by_last.setdefault((n.split(" ")[-1], p["team"]), []).append(pid)
    out, missing = {}, []
    for r in rows:
        first, last = norm(r["first_name"]), norm(r["last_name"])
        hits = by_name.get(f"{first} {last}".strip(), [])
        if len(hits) > 1:
            hits = [h for h in hits if players[h]["team"] == r["team_code"]]
        if not hits and last:  # nomi scritti diversamente: stesso cognome, squadra e iniziale
            hits = [h for h in by_last.get((last.split(" ")[-1], r["team_code"]), [])
                    if norm(players[h]["name"])[:1] == first[:1]]
        if len(hits) == 1 and hits[0] not in out:
            out[hits[0]] = r
        else:
            missing.append(r)
    return out, missing


def build_credits(players, last_week, recent=5):
    """{pid: {cr, role, d}} con d = variazione del prezzo nelle ultime `recent` giornate."""
    rows = _table(range(1, last_week + 1))
    if not rows:
        raise RuntimeError("quotazioni vuote")
    trend = {r["id"]: float(r["plus"] or 0) for r in _table(range(max(1, last_week - recent + 1), last_week + 1))}
    found, missing = match(rows, players)
    if len(found) < 0.8 * len(rows):
        raise RuntimeError(f"abbinati solo {len(found)} giocatori su {len(rows)}")
    if missing:
        print("  quotazioni senza giocatore ESPN: " + ", ".join(f"{r['first_name']} {r['last_name']}" for r in missing[:15]))
    return {pid: {"cr": float(r["cr"]), "role": ROLE.get(r["position"], "A"), "d": round(trend.get(r["id"], 0), 1)}
            for pid, r in found.items()}
