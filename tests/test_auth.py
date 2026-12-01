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
            json={
                "full_name": "Clinic User",
                "username": "clinic-user",
                "password": "a-strong-local-password",
                "role": "Nurse",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["user"]["full_name"], "Clinic User")
        self.assertEqual(response.json["user"]["role"], "Nurse")
        self.assertFalse(self.client.get("/api/auth/status").json["authenticated"])

        with sqlite3.connect(model_server.DATABASE_FILE) as connection:
            password_hash = connection.execute("SELECT password_hash FROM users").fetchone()[0]
        self.assertNotEqual(password_hash, "a-strong-local-password")

        second_setup = self.client.post(
            "/api/auth/setup",
            json={
                "full_name": "Another User",
                "username": "another-user",
                "password": "another-strong-password",
                "role": "Doctor",
            },
        )
        self.assertEqual(second_setup.status_code, 409)

    def test_protected_model_requires_login_and_logout_clears_session(self):
        self.assertEqual(self.client.get("/api/model").status_code, 401)
        self.client.post(
            "/api/auth/setup",
            json={
                "full_name": "Clinic User",
                "username": "clinic-user",
                "password": "a-strong-local-password",
                "role": "Doctor",
            },
        )
        self.assertEqual(
            self.client.post(
                "/api/auth/login",
                json={"username": "clinic-user", "password": "a-strong-local-password"},
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.get("/api/model").status_code,
            503,
        )

        self.client.post("/api/auth/logout", json={})
        self.assertEqual(self.client.get("/api/model").status_code, 401)

    def test_login_rejects_bad_credentials_and_cross_origin_requests(self):
        self.client.post(
            "/api/auth/setup",
            json={
                "full_name": "Clinic User",
                "username": "clinic-user",
                "password": "a-strong-local-password",
                "role": "Doctor",
            },
        )
        self.client.post("/api/auth/logout", json={})
        successful_login = self.client.post(
            "/api/auth/login",
            json={"username": "clinic-user", "password": "a-strong-local-password"},
        )
        self.assertEqual(successful_login.status_code, 200)
        self.assertEqual(successful_login.json["user"]["full_name"], "Clinic User")
        self.assertEqual(successful_login.json["user"]["role"], "Doctor")
        self.assertIn("HttpOnly", successful_login.headers["Set-Cookie"])
        self.assertIn("SameSite=Strict", successful_login.headers["Set-Cookie"])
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

    def test_existing_account_database_is_migrated(self):
        with sqlite3.connect(model_server.DATABASE_FILE) as connection:
            connection.execute(
                """CREATE TABLE legacy_users (
                    username TEXT PRIMARY KEY COLLATE NOCASE,
                    password_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                )"""
            )
            connection.execute(
                "INSERT INTO legacy_users (username, password_hash) VALUES (?, ?)",
                ("old-clinician", "existing-hash"),
            )
            connection.execute("DROP TABLE users")
            connection.execute("ALTER TABLE legacy_users RENAME TO users")

        model_server.initialize_auth_storage()
        with sqlite3.connect(model_server.DATABASE_FILE) as connection:
            row = connection.execute(
                "SELECT full_name, role FROM users WHERE username = ?",
                ("old-clinician",),
            ).fetchone()
        self.assertEqual(row, ("old-clinician", "Doctor"))


if __name__ == "__main__":
    unittest.main()
