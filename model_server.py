import csv
import json
import io
import logging
import os
from pathlib import Path
from urllib.request import urlopen

import joblib
from flask import Flask, jsonify, send_file, send_from_directory
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score
from sklearn.pipeline import Pipeline
from sklearn.model_selection import train_test_split


ROOT = Path(__file__).resolve().parent
MODEL_DIR = ROOT / "model_artifacts"
MODEL_FILE = MODEL_DIR / "symptom_classifier.joblib"
MODEL_EXPORT_FILE = MODEL_DIR / "browser_model.json"
METADATA_FILE = MODEL_DIR / "metadata.json"
DATASET_ID = "gretelai/symptom_to_diagnosis"
DATASET_URL = (
    "https://raw.githubusercontent.com/NVIDIA/GenerativeAIExamples/main/"
    "nemo/NeMo-Data-Designer/data/gretelai_symptom_to_diagnosis.csv"
)
MODEL_NAME = "TF-IDF + Logistic Regression"
app = Flask(__name__, static_folder=None)
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

classifier = None
model_metadata = None
model_error = None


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
def browser_model():
    if not MODEL_EXPORT_FILE.is_file():
        return jsonify({
            "error": "The local model is not ready. Start the server while connected to the internet once so it can download the public training dataset and build the browser model.",
        }), 503
    response = send_file(MODEL_EXPORT_FILE, mimetype="application/json", conditional=True)
    response.headers["Cache-Control"] = "no-cache"
    return response


if __name__ == "__main__":
    initialize_model()
    host = os.environ.get("CLINIQ_HOST", "127.0.0.1")
    port = int(os.environ.get("CLINIQ_PORT", "4173"))
    app.run(host=host, port=port, debug=False)
