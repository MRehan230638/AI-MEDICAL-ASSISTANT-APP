# Cliniq — AI Medical Assistant

Cliniq is an offline-capable clinical decision-support prototype based on the requirements in `Health Monitoring System using AI.pdf`. Its symptom classifier is trained locally from the public `gretelai/symptom_to_diagnosis` dataset and exported for inference in the browser.

## Features

- First-install registration with full name, username, password, and role; subsequent starts show sign-in
- Signed-in profile name and role in the sidebar
- Locally trained TF-IDF + Logistic Regression symptom classifier (22 dataset labels)
- Diagnosis suggestions are ranked by the trained classifier, not selected by a symptom-score threshold; emergency phrase warnings use separate keyword rules
- Held-out test-set metric shown as a dataset metric, not as clinical accuracy
- Symptom ranking explanations and urgent-symptom warnings
- Patient record summary and medication/follow-up extraction
- Randomly loadable fictional patient and record examples
- Local assessment history
- Responsive desktop and mobile interface
- Browser-side model inference and PWA caching for subsequent offline use
- First-run local account, server-side password hashing, and password-protected offline unlock
- AES-GCM encryption for saved assessment history in browser storage
- Patient text stays in the browser and is not sent to an external AI service

> This is an educational prototype, not a clinically validated diagnostic system. Its ranked labels and model scores are not diagnoses or calibrated probabilities. Do not use it to make treatment decisions or delay emergency care.

## Setup and run

macOS/Linux:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
npm start
```

Windows PowerShell (no activation-policy change needed):

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe model_server.py
```

Open `http://localhost:4173`. On the first run, create the single local account with a password of at least 12 characters. The server stores a scrypt password hash, and this browser stores a password-derived verifier for offline sign-in. The first start also needs internet access to download the public dataset and train the local model; later starts use the saved model under `model_artifacts/`. Open and sign in once while online so the browser can cache the model and app assets for offline use.

Saved assessment history is encrypted in browser storage with AES-GCM using a key derived from the account password. Offline sign-in works only in the same browser profile that has signed in online before. There is no password reset; forgetting the password can make saved history unrecoverable. The local account database and session secret are stored under the ignored `instance/` folder. Roles are profile labels, not separate access-control permissions. This is a local-device prototype, not a multi-user authentication system or a substitute for OS disk encryption.

The UI and model server bind to `127.0.0.1` by default. Keep the server on localhost when working with patient information; do not expose it to a public or untrusted network.

Synthetic examples can be loaded using **Load fictional sample**. They are invented test data, not real patient records.

## Test

```bash
npm test
python3 -m py_compile model_server.py
python3 -m unittest discover -s tests
```

On Windows, run Python checks with `py -m py_compile model_server.py` and `py -m unittest discover -s tests`.

Training data: [gretelai/symptom_to_diagnosis](https://huggingface.co/datasets/gretelai/symptom_to_diagnosis), mirrored as a CSV by [NVIDIA GenerativeAIExamples](https://github.com/NVIDIA/GenerativeAIExamples/blob/main/nemo/NeMo-Data-Designer/data/gretelai_symptom_to_diagnosis.csv). The data is Apache-2.0. The TF-IDF + Logistic Regression model ranks learned labels from the entered text; it is not a generative medical AI, and its test accuracy does not establish clinical validity. Emergency warnings are separate keyword rules.