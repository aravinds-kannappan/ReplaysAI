import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import insights


class WhatIfTest(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(insights.router)
        self.client = TestClient(app)
        self.game = {
            "status": "final", "home_score": 119, "away_score": 107,
            "home_team": {"name": "Denver"}, "away_team": {"name": "Oklahoma City"},
        }

    def request(self, game):
        with patch.object(insights, "_game_facts", return_value=("NBA", game, [], [])), \
             patch.object(insights, "llm_text", return_value=None) as model:
            response = self.client.get("/api/games/1/whatif")
        self.assertEqual(response.status_code, 200)
        return response.json(), model

    def test_score_arithmetic_for_away_loss(self):
        result, _ = self.request(self.game)
        self.assertEqual(result["generated_by"], "data")
        self.assertIn("Oklahoma City 107 – Denver 119", result["scenarios"])
        self.assertIn("12 more points", result["scenarios"])
        self.assertIn("13 more would put Oklahoma City ahead by one", result["scenarios"])
        self.assertIn("not a prediction", result["scenarios"])

    def test_home_loss_and_tie(self):
        result, _ = self.request({**self.game, "home_score": 0, "away_score": 3})
        self.assertIn("Denver had scored 3 more", result["scenarios"])
        result, _ = self.request({**self.game, "home_score": 3, "away_score": 3})
        self.assertIn("One additional point", result["scenarios"])

    def test_nonfinal_or_missing_score_does_not_invent_scenario(self):
        for change in ({"status": "live"}, {"status": "scheduled"}, {"home_score": None}):
            result, model = self.request({**self.game, **change})
            self.assertIn("after a scored final", result["scenarios"])
            model.assert_not_called()


if __name__ == "__main__":
    unittest.main()
