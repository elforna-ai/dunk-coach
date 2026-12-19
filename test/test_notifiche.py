"""Test degli avvisi infortuni: python -m unittest discover test"""
import datetime as dt
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "pipeline"))
from notifiche import decide, when_text  # noqa: E402

NOW = dt.datetime(2026, 12, 19, 20, 0, tzinfo=dt.timezone.utc)  # 21:00 in Italia
CFG = {
    "t": 1,
    "roster": [
        {"pid": "1", "name": "Dyson Daniels", "team": "ATL", "role": "G"},
        {"pid": "2", "name": "Ja'Kobe Coward", "team": "MEM", "role": "G"},
        {"pid": "3", "name": "Domantas Sabonis", "team": "SAC", "role": "C"},
        {"pid": "4", "name": "Anthony Edwards", "team": "MIN", "role": "G"},
    ],
    "lineup": {"starters": ["1"], "sixth": None, "bench": ["2", "3"], "captain": "1"},
}
GAMES = [
    {"id": "g1", "utc": "2026-12-20T00:30Z", "home": "ATL", "away": "BOS", "started": False},
    {"id": "g2", "utc": "2026-12-20T01:00Z", "home": "MEM", "away": "DAL", "started": False},
    {"id": "g3", "utc": "2026-12-19T19:00Z", "home": "SAC", "away": "LAL", "started": True},
    {"id": "g4", "utc": "2026-12-20T02:00Z", "home": "MIN", "away": "DEN", "started": False},
]


class Avvisi(unittest.TestCase):
    def test_titolare_day_to_day(self):
        inj = {"1": {"status": "Day-To-Day", "comment": "Ankle"}}
        msgs, sent = decide(CFG, inj, GAMES, {}, NOW)
        self.assertEqual(len(msgs), 1)
        self.assertIn("Daniels: Day-To-Day", msgs[0]["title"])
        self.assertIn("Titolare e capitano", msgs[0]["message"])
        self.assertIn("ATL vs BOS stanotte alle 01:30", msgs[0]["message"])
        self.assertIn("Coward", msgs[0]["message"])  # stessa posizione, in panchina, gioca
        self.assertEqual(msgs[0]["priority"], 4)
        # al giro dopo, stesso stato: niente
        self.assertEqual(decide(CFG, inj, GAMES, sent, NOW)[0], [])
        # passa a Out: nuovo avviso
        msgs2, sent = decide(CFG, {"1": {"status": "Out", "comment": "Out"}}, GAMES, sent, NOW)
        self.assertIn("non dovrebbe giocare", msgs2[0]["title"])
        # esce dalla lista: avviso di rientro
        msgs3, _ = decide(CFG, {}, GAMES, sent, NOW)
        self.assertIn("non è più nella lista", msgs3[0]["title"])

    def test_partita_iniziata_e_fuori_formazione_ignorati(self):
        inj = {"3": {"status": "Out", "comment": ""}, "4": {"status": "Out", "comment": ""}}
        self.assertEqual(decide(CFG, inj, GAMES, {}, NOW)[0], [])

    def test_senza_formazione_guarda_tutta_la_rosa(self):
        cfg = {**CFG, "lineup": None}
        msgs, _ = decide(cfg, {"4": {"status": "Out", "comment": ""}}, GAMES, {}, NOW)
        self.assertEqual(len(msgs), 1)
        self.assertIn("In rosa", msgs[0]["message"])

    def test_senza_formazione_un_avviso_per_cambio_di_stato(self):
        cfg = {**CFG, "lineup": None}
        inj = {"4": {"status": "Out", "comment": ""}}
        _, sent = decide(cfg, inj, GAMES, {}, NOW)
        # partita successiva, sempre Out: niente di nuovo
        games2 = [{**GAMES[3], "id": "g5", "utc": "2026-12-21T02:00Z"}]
        later = dt.datetime(2026, 12, 20, 12, 0, tzinfo=dt.timezone.utc)
        self.assertEqual(decide(cfg, inj, games2, sent, later)[0], [])

    def test_promemoria_prima_della_partita(self):
        inj = {"2": {"status": "Day-To-Day", "comment": ""}}
        _, sent = decide(CFG, inj, GAMES, {}, NOW)
        later = dt.datetime(2026, 12, 20, 0, 0, tzinfo=dt.timezone.utc)
        msgs, sent = decide(CFG, inj, GAMES, sent, later)
        self.assertEqual(len(msgs), 1)
        self.assertIn("Tra 60 minuti", msgs[0]["title"])
        self.assertEqual(decide(CFG, inj, GAMES, sent, later)[0], [])

    def test_orari(self):
        start = dt.datetime(2026, 12, 20, 19, 0, tzinfo=dt.timezone.utc)
        self.assertEqual(when_text(start, NOW), "domani alle 20:00")


if __name__ == "__main__":
    unittest.main()
