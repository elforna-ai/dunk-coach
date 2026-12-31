import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "pipeline"))
from allenatori import coach_score, expected  # noqa: E402
from crediti import match  # noqa: E402


class Allenatori(unittest.TestCase):
    def test_tabella(self):
        self.assertEqual(coach_score(105, 100), 15)
        self.assertEqual(coach_score(106, 100), 18)
        self.assertEqual(coach_score(121, 94), 28 + 5 + 5)
        self.assertEqual(coach_score(94, 121), -20 - 3 - 3)
        self.assertEqual(coach_score(110, 108, ot=True), 18)
        self.assertEqual(coach_score(145, 100), 35 + 5)

    def test_atteso(self):
        p, n, w = expected(8, 225)
        self.assertGreater(w, .65)
        self.assertGreater(p - n, 0)
        self.assertLess(expected(-8, 225)[2], .35)


class Abbinamento(unittest.TestCase):
    def test_nomi(self):
        players = {"1": {"name": "Nikola Jokić", "team": "DEN"}, "2": {"name": "Jaime Jaquez Jr.", "team": "MIL"},
                   "3": {"name": "Nicolas Claxton", "team": "CHI"}}
        rows = [{"first_name": a, "last_name": b, "team_code": t} for a, b, t in
                (("Nikola", "Jokic", "DEN"), ("Jaime", "Jaquez", "MIL"), ("Nic", "Claxton", "CHI"), ("Tizio", "Ignoto", "NYK"))]
        found, missing = match(rows, players)
        self.assertEqual(set(found), {"1", "2", "3"})
        self.assertEqual(len(missing), 1)


if __name__ == "__main__":
    unittest.main()
