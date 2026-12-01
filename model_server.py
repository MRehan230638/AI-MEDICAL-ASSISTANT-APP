import csv
import json
import io
import logging
import os
import re
import secrets
import sqlite3
from datetime import timedelta
from functools import wraps
from pathlib import Path
from urllib.request import urlopen

import joblib
from flask import Flask, jsonify, send_file, send_from_directory
from flask import request, session
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score
from sklearn.pipeline import Pipeline
from sklearn.model_selection import train_test_split
from werkzeug.security import check_password_hash, generate_password_hash


ROOT = Path(__file__).resolve().parent
MODEL_DIR = ROOT / "model_artifacts"
MODEL_FILE = MODEL_DIR / "symptom_classifier.joblib"
MODEL_EXPORT_FILE = MODEL_DIR / "browser_model.json"
METADATA_FILE = MODEL_DIR / "metadata.json"
INSTANCE_DIR = Path(os.environ.get("CLINIQ_INSTANCE_DIR", ROOT / "instance"))
DATABASE_FILE = INSTANCE_DIR / "cliniq.sqlite3"
SECRET_FILE = INSTANCE_DIR / "session-secret"
DATASET_ID = "gretelai/symptom_to_diagnosis"
DATASET_URL = (
    "https://raw.githubusercontent.com/NVIDIA/GenerativeAIExamples/main/"
    "nemo/NeMo-Data-Designer/data/gretelai_symptom_to_diagnosis.csv"
)
MODEL_NAME = "TF-IDF + Logistic Regression"
USER_ROLES = {"Doctor", "Nurse", "Clinic administrator"}
app = Flask(__name__, static_folder=None)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Strict",
    SESSION_COOKIE_SECURE=False,
    PERMANENT_SESSION_LIFETIME=timedelta(hours=12),
    MAX_CONTENT_LENGTH=16 * 1024,
)
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

classifier = None
model_metadata = None
model_error = None


def initialize_auth_storage():
    INSTANCE_DIR.mkdir(parents=True, exist_ok=True)
    if "CLINIQ_SECRET_KEY" in os.environ:
        app.secret_key = os.environ["CLINIQ_SECRET_KEY"]
    else:
        if not SECRET_FILE.exists():
            SECRET_FILE.write_text(secrets.token_urlsafe(48), encoding="utf-8")
            if os.name != "nt":
                SECRET_FILE.chmod(0o600)
        app.secret_key = SECRET_FILE.read_text(encoding="utf-8").strip()

    with sqlite3.connect(DATABASE_FILE) as connection:
        connection.execute(
            """CREATE TABLE IF NOT EXISTS users (
                username TEXT PRIMARY KEY COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )"""
        )
        columns = {
            row[1]
            for row in connection.execute("PRAGMA table_info(users)").fetchall()
        }
        if "full_name" not in columns:
            connection.execute("ALTER TABLE users ADD COLUMN full_name TEXT NOT NULL DEFAULT ''")
        if "role" not in columns:
            connection.execute("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'Doctor'")
        connection.execute(
            "UPDATE users SET full_name = username WHERE full_name = '' OR full_name IS NULL"
        )


def has_local_user():
    with sqlite3.connect(DATABASE_FILE) as connection:
        return connection.execute("SELECT 1 FROM users LIMIT 1").fetchone() is not None


def require_local_login(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        if not session.get("username"):
            return jsonify({"error": "Sign in is required."}), 401
        return handler(*args, **kwargs)

    return wrapped


def same_origin_request():
    origin = request.headers.get("Origin")
    return origin is None or origin.rstrip("/") == request.host_url.rstrip("/")


def auth_payload():
    if not same_origin_request():
        return None, (jsonify({"error": "Cross-origin authentication request rejected."}), 403)
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return None, (jsonify({"error": "Expected a JSON request body."}), 400)
    username = payload.get("username")
    password = payload.get("password")
    if not isinstance(username, str) or not isinstance(password, str):
        return None, (jsonify({"error": "Username and password are required."}), 400)
    username = username.strip().lower()
    if not re.fullmatch(r"[a-z0-9._-]{3,64}", username):
        return None, (jsonify({"error": "Use 3-64 letters, numbers, dots, underscores or hyphens for the username."}), 400)
    if not 1 <= len(password) <= 1024:
        return None, (jsonify({"error": "Password length is invalid."}), 400)
    return {
        "username": username,
        "password": password,
        "full_name": payload.get("full_name"),
        "role": payload.get("role"),
    }, None


def validate_registration_profile(payload):
    full_name = payload["full_name"]
    role = payload["role"]
    if not isinstance(full_name, str) or not 2 <= len(full_name.strip()) <= 100:
        return None, (jsonify({"error": "Enter a name between 2 and 100 characters."}), 400)
    if not isinstance(role, str) or role not in USER_ROLES:
        return None, (jsonify({"error": "Select a valid role."}), 400)
    return {"full_name": full_name.strip(), "role": role}, None


@app.after_request
def set_security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
        "connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    )
    return response


@app.get("/api/auth/status")
def auth_status():
    response = jsonify({
        "setup_required": not has_local_user(),
        "authenticated": bool(session.get("username")),
    })
    response.headers["Cache-Control"] = "no-store"
    return response


@app.post("/api/auth/setup")
def auth_setup():
    payload, error = auth_payload()
    if error:
        return error
    profile, error = validate_registration_profile(payload)
    if error:
        return error
    username, password = payload["username"], payload["password"]
    if len(password) < 12:
        return jsonify({"error": "Choose a password with at least 12 characters."}), 400

    with sqlite3.connect(DATABASE_FILE, timeout=5) as connection:
        connection.execute("BEGIN IMMEDIATE")
        exists = connection.execute("SELECT 1 FROM users LIMIT 1").fetchone()
        if exists:
            return jsonify({"error": "A local account already exists."}), 409
        connection.execute(
            "INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)",
            (username, generate_password_hash(password), profile["full_name"], profile["role"]),
        )
    return jsonify({"ok": True, "user": {"username": username, **profile}})


@app.post("/api/auth/login")
def auth_login():
    payload, error = auth_payload()
    if error:
        return error
    username, password = payload["username"], payload["password"]
    with sqlite3.connect(DATABASE_FILE) as connection:
        connection.row_factory = sqlite3.Row
        user = connection.execute(
            "SELECT username, password_hash, full_name, role FROM users WHERE username = ?",
            (username,),
        ).fetchone()

    if user is None or not check_password_hash(user["password_hash"], password):
        session.clear()
        return jsonify({"error": "Invalid username or password."}), 401
    session.clear()
    session["username"] = user["username"]
    session.permanent = True
    return jsonify({
        "ok": True,
        "user": {
            "username": user["username"],
            "full_name": user["full_name"],
            "role": user["role"],
        },
    })


@app.post("/api/auth/logout")
def auth_logout():
    if not same_origin_request():
        return jsonify({"error": "Cross-origin authentication request rejected."}), 403
    session.clear()
    return jsonify({"ok": True})


def train_model():
    with urlopen(DATASET_URL, timeout=30) as response:
        rows = list(csv.DictReader(io.TextIOWrapper(response, encoding="utf-8")))
    if not rows or not {"diagnosis", "patient_summary"}.issubset(rows[0]):
        raise ValueError(f"The public dataset at {DATASET_URL} has an unexpected format")

    texts = [row["patient_summary"] for row in rows]
    labels = [row["diagnosis"] for row in rows]
    train_texts, test_texts, train_labels, test_labels = train_test_split(
        texts,
        labels,
        test_size=0.2,
        random_state=42,
        stratify=labels,
    )

    model = Pipeline([
        ("tfidf", TfidfVectorizer(
            lowercase=True,
            strip_accents="unicode",
            ngram_range=(1, 2),
            min_df=2,
            sublinear_tf=True,
        )),
        ("classifier", LogisticRegression(
            max_iter=1000,
            class_weight="balanced",
            random_state=42,
        )),
    ])
    model.fit(train_texts, train_labels)
    test_predictions = model.predict(test_texts)
    metadata = {
        "name": MODEL_NAME,
        "dataset": DATASET_ID,
        "dataset_license": "Apache-2.0",
        "source_url": DATASET_URL,
        "train_examples": len(train_texts),
        "test_examples": len(test_texts),
        "labels": len(model.classes_),
        "test_accuracy": float(accuracy_score(test_labels, test_predictions)),
    }

    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    joblib.dump(model, MODEL_FILE)
    METADATA_FILE.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    export_browser_model(model, metadata)
    return model, metadata


def export_browser_model(model, metadata):
    vectorizer = model.named_steps["tfidf"]
    estimator = model.named_steps["classifier"]
    artifact = {
        "metadata": metadata,
        "vocabulary": {term: int(index) for term, index in vectorizer.vocabulary_.items()},
        "idf": vectorizer.idf_.tolist(),
        "classes": estimator.classes_.tolist(),
        "coefficients": estimator.coef_.tolist(),
        "intercepts": estimator.intercept_.tolist(),
    }
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    MODEL_EXPORT_FILE.write_text(json.dumps(artifact, separators=(",", ":")), encoding="utf-8")


def load_or_train_model():
    if MODEL_FILE.is_file() and METADATA_FILE.is_file():
        model = joblib.load(MODEL_FILE)
        metadata = json.loads(METADATA_FILE.read_text(encoding="utf-8"))
        if not MODEL_EXPORT_FILE.is_file():
            export_browser_model(model, metadata)
        return model, metadata
    return train_model()


def initialize_model():
    global classifier, model_metadata, model_error
    try:
        classifier, model_metadata = load_or_train_model()
        model_error = None
        logging.info(
            "Local classifier ready: %s (%s test accuracy on %s)",
            MODEL_NAME,
            model_metadata["test_accuracy"],
            DATASET_ID,
        )
    except Exception as error:
        model_error = f"{type(error).__name__}: {error}"
        logging.exception("Could not load or train the local model")


@app.get("/")
def index():
    return send_from_directory(ROOT, "index.html")


@app.get("/<path:filename>")
def static_files(filename):
    allowed_files = {
        "index.html",
        "styles.css",
        "engine.js",
        "app.js",
        "samples.js",
        "manifest.json",
        "sw.js",
    }
    if filename not in allowed_files:
        return jsonify({"error": "Not found"}), 404
    response = send_from_directory(ROOT, filename)
    if filename == "sw.js":
        response.headers["Service-Worker-Allowed"] = "/"
    return response


@app.get("/api/health")
def health():
    return jsonify({
        "model_ready": classifier is not None,
        "model": model_metadata,
        "error": model_error,
    })


@app.get("/api/model")
@require_local_login
def browser_model():
    if not MODEL_EXPORT_FILE.is_file():
        return jsonify({
            "error": "The local model is not ready. Start the server while connected to the internet once so it can download the public training dataset and build the browser model.",
        }), 503
    response = send_file(MODEL_EXPORT_FILE, mimetype="application/json", conditional=True)
    response.headers["Cache-Control"] = "no-cache"
    return response


if __name__ == "__main__":
    initialize_auth_storage()
    initialize_model()
    host = os.environ.get("CLINIQ_HOST", "127.0.0.1")
    port = int(os.environ.get("CLINIQ_PORT", "4173"))
    app.run(host=host, port=port, debug=False)
