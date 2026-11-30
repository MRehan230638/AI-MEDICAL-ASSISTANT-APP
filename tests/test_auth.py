import sqlite3
import tempfile
import unittest
from pathlib import Path

import model_server


class LocalAuthenticationTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        instance = Path(self.temporary_directory.name)
        self.original_paths = (
            model_server.INSTANCE_DIR,
            model_server.DATABASE_FILE,
            model_server.SECRET_FILE,
            model_server.MODEL_EXPORT_FILE,
            model_server.app.secret_key,
        )
        model_server.INSTANCE_DIR = instance
        model_server.DATABASE_FILE = instance / "test.sqlite3"
        model_server.SECRET_FILE = instance / "session-secret"
        model_server.MODEL_EXPORT_FILE = instance / "missing-model.json"
        model_server.app.secret_key = "test-secret"
        model_server.initialize_auth_storage()
        model_server.app.config.update(TESTING=True)
        self.client = model_server.app.test_client()

    def tearDown(self):
        (
            model_server.INSTANCE_DIR,
            model_server.DATABASE_FILE,
            model_server.SECRET_FILE,
            model_server.MODEL_EXPORT_FILE,
            model_server.app.secret_key,
        ) = self.original_paths
        self.temporary_directory.cleanup()

    def test_setup_creates_only_one_password_hashed_account(self):
        status = self.client.get("/api/auth/status")
        self.assertTrue(status.json["setup_required"])

        response = self.client.post(
            "/api/auth/setup",
            json={"username": "clinic-user", "password": "a-strong-local-password"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn("HttpOnly", response.headers["Set-Cookie"])
        self.assertIn("SameSite=Strict", response.headers["Set-Cookie"])

        with sqlite3.connect(model_server.DATABASE_FILE) as connection:
            password_hash = connection.execute("SELECT password_hash FROM users").fetchone()[0]
        self.assertNotEqual(password_hash, "a-strong-local-password")

        second_setup = self.client.post(
            "/api/auth/setup",
            json={"username": "another-user", "password": "another-strong-password"},
        )
        self.assertEqual(second_setup.status_code, 409)

    def test_protected_model_requires_login_and_logout_clears_session(self):
        self.assertEqual(self.client.get("/api/model").status_code, 401)
        self.client.post(
            "/api/auth/setup",
            json={"username": "clinic-user", "password": "a-strong-local-password"},
        )
        self.assertEqual(self.client.get("/api/model").status_code, 503)

        self.client.post("/api/auth/logout", json={})
        self.assertEqual(self.client.get("/api/model").status_code, 401)

    def test_login_rejects_bad_credentials_and_cross_origin_requests(self):
        self.client.post(
            "/api/auth/setup",
            json={"username": "clinic-user", "password": "a-strong-local-password"},
        )
        self.client.post("/api/auth/logout", json={})
        bad_login = self.client.post(
            "/api/auth/login",
            json={"username": "clinic-user", "password": "incorrect-password"},
        )
        self.assertEqual(bad_login.status_code, 401)

        cross_origin = self.client.post(
            "/api/auth/login",
            json={"username": "clinic-user", "password": "a-strong-local-password"},
            headers={"Origin": "https://attacker.example"},
        )
        self.assertEqual(cross_origin.status_code, 403)


if __name__ == "__main__":
    unittest.main()
