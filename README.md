# Cliniq — AI Medical Assistant

Cliniq is an offline-capable clinical decision-support prototype based on the requirements in `Health Monitoring System using AI.pdf`. Its symptom classifier is trained locally from the public `gretelai/symptom_to_diagnosis` dataset and exported for inference in the browser.

## Features

- Locally trained TF-IDF + Logistic Regression symptom classifier (22 dataset labels)
- Held-out test-set metric shown as a dataset metric, not as clinical accuracy
- Symptom ranking explanations and urgent-symptom warnings
- Patient record summary and medication/follow-up extraction
- Randomly loadable fictional patient and record examples
- Local assessment history
- Responsive desktop and mobile interface
- Browser-side model inference and PWA caching for subsequent offline use
- Patient text stays in the browser and is not sent to an external AI service

> This is an educational prototype, not a clinically validated diagnostic system. Its ranked labels and model scores are not diagnoses or calibrated probabilities. Do not use it to make treatment decisions or delay emergency care.

## Setup and run

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
npm start
```

Open `http://localhost:4173`. The first start needs internet access to download the public dataset and train the local model; later starts use the saved model under `model_artifacts/`. Open the app once while online so the browser can cache the model and app assets for offline use.

The UI and model server bind to `127.0.0.1` by default. Keep the server on localhost when working with patient information; do not expose it to a public or untrusted network.

Synthetic examples can be loaded using **Load fictional sample**. They are invented test data, not real patient records.

## Test

```bash
npm test
python3 -m py_compile model_server.py
```

Training data: [gretelai/symptom_to_diagnosis](https://huggingface.co/datasets/gretelai/symptom_to_diagnosis), mirrored as a CSV by [NVIDIA GenerativeAIExamples](https://github.com/NVIDIA/GenerativeAIExamples/blob/main/nemo/NeMo-Data-Designer/data/gretelai_symptom_to_diagnosis.csv). The data is Apache-2.0. Its test accuracy does not establish clinical validity.