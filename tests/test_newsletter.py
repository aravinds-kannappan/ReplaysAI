import unittest
from copy import deepcopy
from unittest.mock import patch

from fastapi.testclient import TestClient
from api import newsletter
from app import app


class NewsletterSharingTests(unittest.TestCase):
    def test_no_storage_never_advertises_a_share_link(self):
        with patch.object(newsletter, "_gather_recent_games", return_value=[]), \
             patch.object(newsletter, "_write_newsletter", return_value=(None, "fallback")), \
             patch.object(newsletter.store, "store_enabled", return_value=False):
            response = TestClient(app).post("/api/newsletter/generate", json={"user_id": "test"})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["content_md"])
        self.assertNotIn("share_token", response.json())

    def test_failed_write_never_advertises_a_share_link(self):
        with patch.object(newsletter, "_gather_recent_games", return_value=[]), \
             patch.object(newsletter, "_write_newsletter", return_value=(None, "fallback")), \
             patch.object(newsletter.store, "store_enabled", return_value=True), \
             patch.object(newsletter.store, "get_redis", side_effect=RuntimeError("write failed")):
            response = TestClient(app).post("/api/newsletter/generate", json={"user_id": "test"})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["content_md"])
        self.assertNotIn("share_token", response.json())

    def test_successful_save_returns_a_resolvable_link(self):
        saved = {}

        def save(token, payload):
            saved[token] = deepcopy(payload)
            return True

        with patch.object(newsletter, "_gather_recent_games", return_value=[]), \
             patch.object(newsletter, "_write_newsletter", return_value=(None, "fallback")), \
             patch.object(newsletter.store, "save_newsletter", side_effect=save), \
             patch.object(newsletter.store, "get_newsletter", side_effect=lambda token: saved.get(token)):
            client = TestClient(app)
            response = client.post("/api/newsletter/generate", json={"user_id": "test"})
            self.assertEqual(response.status_code, 200)
            token = response.json()["share_token"]
            shared = client.get(f"/api/newsletter/share/{token}")
        self.assertEqual(shared.status_code, 200)
        self.assertEqual(shared.json()["content_md"], response.json()["content_md"])


if __name__ == "__main__":
    unittest.main()
