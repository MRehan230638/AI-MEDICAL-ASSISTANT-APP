const engine = window.CliniqEngine;

const symptomList = document.getElementById("symptomList");
const selectedSymptoms = new Set();
let currentResult = null;
let browserModel = null;
let historyRecords = [];
let historyKey = null;
const AUTH_STORAGE_KEY = "cliniq-local-auth-v1";
const ENCRYPTED_HISTORY_KEY = "cliniq-history-encrypted-v1";
const PASSWORD_KDF_ITERATIONS = 310_000;

function base64Encode(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

function base64Decode(value) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

async function deriveAccountMaterial(password, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const sourceKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PASSWORD_KDF_ITERATIONS, hash: "SHA-256" },
    sourceKey,
    512
  ));
  const historyKey = await crypto.subtle.importKey("raw", derived.slice(32), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  return { salt, verifier: derived.slice(0, 32), historyKey };
}

function getOfflineCredential() {
  const stored = localStorage.getItem(AUTH_STORAGE_KEY);
  if (!stored) return null;
  try {
    return JSON.parse(stored);
  } catch {
    return null;
  }
}

function storeOfflineCredential(user, material) {
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
    username: user.username,
    full_name: user.full_name,
    role: user.role,
    salt: base64Encode(material.salt),
    verifier: base64Encode(material.verifier),
    iterations: PASSWORD_KDF_ITERATIONS
  }));
}

function matchesVerifier(actual, expected) {
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < actual.length; index += 1) difference |= actual[index] ^ expected[index];
  return difference === 0;
}

function setAuthPanel(mode, message) {
  const setupMode = mode === "setup";
  document.getElementById("setupForm").hidden = !setupMode;
  document.getElementById("loginForm").hidden = setupMode;
  document.getElementById("authTitle").textContent = setupMode ? "Set up your account" : "Sign in";
  document.getElementById("authMessage").textContent = message;
}

async function postAuth(path, payload) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify(payload)
  });
  const responsePayload = await response.json();
  if (!response.ok) throw new Error(responsePayload.error || "Authentication failed.");
  return responsePayload;
}

async function loadEncryptedHistory() {
  const encrypted = localStorage.getItem(ENCRYPTED_HISTORY_KEY);
  if (encrypted) {
    const record = JSON.parse(encrypted);
    const clearText = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64Decode(record.iv) },
      historyKey,
      base64Decode(record.ciphertext)
    );
    historyRecords = JSON.parse(new TextDecoder().decode(clearText));
    return;
  }

  historyRecords = JSON.parse(localStorage.getItem("cliniq-history") || "[]");
  if (historyRecords.length) await saveEncryptedHistory();
}

async function saveEncryptedHistory() {
  if (!historyKey) throw new Error("Sign in before saving patient history.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    historyKey,
    new TextEncoder().encode(JSON.stringify(historyRecords))
  );
  localStorage.setItem(ENCRYPTED_HISTORY_KEY, JSON.stringify({
    iv: base64Encode(iv),
    ciphertext: base64Encode(new Uint8Array(ciphertext))
  }));
  localStorage.removeItem("cliniq-history");
}

async function unlockApp(material, user) {
  historyKey = material.historyKey;
  try {
    await loadEncryptedHistory();
  } catch (error) {
    historyKey = null;
    throw new Error("Could not decrypt local assessment history. Check that you are using the password that created it.");
  }
  document.getElementById("authGate").hidden = true;
  document.getElementById("appShell").hidden = false;
  document.getElementById("profileName").textContent = user.full_name || user.username;
  document.getElementById("profileRole").textContent = user.role || "Doctor";
  document.getElementById("profileInitials").textContent = (user.full_name || user.username)
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
  renderHistory();
  await updateModelStatus();
}

async function initializeAuth() {
  try {
    const response = await fetch("/api/auth/status", { cache: "no-store" });
    if (!response.ok) throw new Error("The local server did not return account status.");
    const status = await response.json();
    if (status.setup_required) {
      setAuthPanel("setup", "Create a password-protected account for this device.");
    } else {
      const localCredential = getOfflineCredential();
      if (localCredential) document.getElementById("loginUsername").value = localCredential.username;
      setAuthPanel("login", "Sign in with your local account.");
    }
  } catch {
    const localCredential = getOfflineCredential();
    if (localCredential) {
      document.getElementById("loginUsername").value = localCredential.username;
      setAuthPanel("login", "Local server unavailable. Enter the password previously used on this browser to sign in offline.");
    } else {
      setAuthPanel("login", "Connect to the local server and sign in once before using offline sign-in.");
    }
  }
}

document.getElementById("setupForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const fullName = document.getElementById("setupFullName").value.trim();
  const username = document.getElementById("setupUsername").value.trim().toLowerCase();
  const password = document.getElementById("setupPassword").value;
  const role = document.getElementById("setupRole").value;
  try {
    await postAuth("/api/auth/setup", {
      full_name: fullName,
      username,
      password,
      role
    });
    document.getElementById("setupForm").reset();
    document.getElementById("loginUsername").value = username;
    setAuthPanel("login", "Account registered. Sign in with your new username and password.");
  } catch (error) {
    setAuthPanel("setup", error.message || "Account setup failed.");
  }
});

document.getElementById("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = document.getElementById("loginUsername").value.trim().toLowerCase();
  const password = document.getElementById("loginPassword").value;
  const localCredential = getOfflineCredential();
  let onlineUser = null;

  try {
    const response = await postAuth("/api/auth/login", { username, password });
    onlineUser = response.user;
  } catch (error) {
    if (!(error instanceof TypeError) || !localCredential || localCredential.username !== username) {
      setAuthPanel("login", error.message || "Sign-in failed.");
      return;
    }
    try {
      const material = await deriveAccountMaterial(password, base64Decode(localCredential.salt));
      if (!matchesVerifier(material.verifier, base64Decode(localCredential.verifier))) {
        setAuthPanel("login", "Invalid username or password.");
        return;
      }
      await unlockApp(material, localCredential);
      return;
    } catch (offlineError) {
      setAuthPanel("login", offlineError.message || "Offline sign-in failed.");
      return;
    }
  }

  try {
    let material;
    if (localCredential && localCredential.username === username) {
      material = await deriveAccountMaterial(password, base64Decode(localCredential.salt));
      if (!matchesVerifier(material.verifier, base64Decode(localCredential.verifier))) {
        throw new Error("The password changed since this browser's offline data was encrypted. Existing history cannot be unlocked with this password.");
      }
    } else {
      material = await deriveAccountMaterial(password);
    }
    const user = onlineUser || localCredential;
    storeOfflineCredential(user, material);
    await unlockApp(material, user);
  } catch (error) {
    setAuthPanel("login", error.message || "Sign-in failed.");
  }
});

function renderSymptoms(filter = "") {
  const query = normalizeText(filter);
  symptomList.innerHTML = "";
  engine.symptomCatalog
    .filter((symptom) => normalizeText(symptom).includes(query))
    .forEach((symptom) => {
      const normalized = normalizeText(symptom);
      const button = document.createElement("button");
      button.type = "button";
      button.className = `symptom-chip${selectedSymptoms.has(normalized) ? " selected" : ""}`;
      button.textContent = symptom;
      button.setAttribute("aria-pressed", selectedSymptoms.has(normalized) ? "true" : "false");
      button.addEventListener("click", () => toggleSymptom(normalized, symptom));
      symptomList.appendChild(button);
    });
}

function normalizeText(value) {
  return String(value).toLowerCase();
}

function toggleSymptom(normalized, label) {
  if (selectedSymptoms.has(normalized)) selectedSymptoms.delete(normalized);
  else selectedSymptoms.add(normalized);
  renderSymptoms(document.getElementById("symptomSearch").value);
  document.getElementById("customSymptom").dataset.label = label;
}

function addCustomSymptom() {
  const input = document.getElementById("customSymptom");
  const label = input.value.trim();
  if (!label) return;
  const normalized = normalizeText(label);
  selectedSymptoms.add(normalized);
  input.value = "";
  renderSymptoms(document.getElementById("symptomSearch").value);
  showToast(`Added “${label}”`);
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.add("show");
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.remove("show"), 2600);
}

function switchView(view) {
  document.querySelectorAll(".view").forEach((item) => item.classList.remove("active"));
  document.querySelectorAll(".nav-item[data-view]").forEach((item) => item.classList.remove("active"));
  document.getElementById(`${view}View`).classList.add("active");
  document.querySelector(`.nav-item[data-view="${view}"]`)?.classList.add("active");
  document.getElementById("pageTitle").textContent =
    view === "assessment" ? "New assessment" : view === "records" ? "Patient records" : "Assessment history";
  document.querySelector(".sidebar").classList.remove("open");
}

document.querySelectorAll(".nav-item[data-view]").forEach((button) => {
  button.addEventListener("click", () => switchView(button.dataset.view));
});

document.getElementById("menuButton").addEventListener("click", () => {
  document.querySelector(".sidebar").classList.toggle("open");
});

document.getElementById("symptomSearch").addEventListener("input", (event) => renderSymptoms(event.target.value));
document.getElementById("addSymptomButton").addEventListener("click", addCustomSymptom);
document.getElementById("customSymptom").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    addCustomSymptom();
  }
});
document.getElementById("themeButton").addEventListener("click", () => {
  document.body.classList.toggle("dark");
  localStorage.setItem("cliniq-theme", document.body.classList.contains("dark") ? "dark" : "light");
});

if (localStorage.getItem("cliniq-theme") === "dark") document.body.classList.add("dark");

document.getElementById("privacyButton").addEventListener("click", () => {
  document.getElementById("privacyDialog").showModal();
});

document.getElementById("assessmentForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = document.getElementById("patientName").value.trim();
  if (!name) {
    document.getElementById("patientName").focus();
    showToast("Enter a patient name");
    return;
  }
  if (!selectedSymptoms.size) {
    showToast("Select at least one symptom");
    return;
  }

  const observations = document.getElementById("observations").value;
  let result;
  try {
    result = engine.predict(`${[...selectedSymptoms].join(", ")} ${observations}`, browserModel);
  } catch (error) {
    showToast(error.message || "The local model could not assess this case.");
    return;
  }

  currentResult = {
    patientName: name,
    age: document.getElementById("patientAge").value,
    sex: document.getElementById("patientSex").value,
    symptoms: [...selectedSymptoms],
    observations,
    createdAt: new Date().toISOString(),
    diagnoses: result.diagnoses,
    urgent: result.urgent,
    explanation: result.explanation,
    modelInfo: result.model
  };
  renderResult(result);
});

function renderResult(result) {
  document.getElementById("emptyResults").hidden = true;
  const card = document.getElementById("resultCard");
  card.hidden = false;

  const urgentBanner = document.getElementById("urgentBanner");
  urgentBanner.hidden = !result.urgent;
  urgentBanner.textContent = result.urgent
    ? `Urgent symptom(s) noted: ${result.urgent_symptoms.join(", ")}. Seek emergency assessment for severe or rapidly worsening symptoms.`
    : "";

  document.getElementById("confidenceBadge").textContent = "Local ML model";
  document.getElementById("confidenceBadge").className = "confidence-badge";
  document.getElementById("resultTitle").textContent = "Model-ranked possibilities";

  const diagnosisList = document.getElementById("diagnosisList");
  diagnosisList.innerHTML = "";
  if (!result.diagnoses.length) {
    diagnosisList.innerHTML = '<p class="no-match">No reliable pattern found. Add more clinical detail and reassess.</p>';
  } else {
    result.diagnoses.forEach((diagnosis, index) => {
      const item = document.createElement("div");
      item.className = "diagnosis-item";
      item.innerHTML = `<div><span>${index + 1}</span><strong>${escapeHtml(diagnosis.name)}</strong></div><em>Rank ${index + 1}</em>`;
      diagnosisList.appendChild(item);
    });
  }

  const recommendationList = document.getElementById("recommendationList");
  recommendationList.innerHTML = "";
  const recommendations = [
    "Treat these model-ranked labels as prompts for clinical review, not a diagnosis or treatment plan.",
    "Check vital signs, medical history, examination findings and appropriate tests before making decisions.",
    "Seek urgent assessment for severe, rapidly worsening or concerning symptoms."
  ];
  recommendations.forEach((recommendation) => {
    const li = document.createElement("li");
    li.textContent = recommendation;
    recommendationList.appendChild(li);
  });
  const model = result.model;
  const accuracyNote = model?.test_accuracy == null
    ? ""
    : ` Its held-out dataset accuracy was ${Math.round(model.test_accuracy * 100)}%; this is not a measure of clinical safety or accuracy.`;
  document.getElementById("explanationText").textContent =
    `${result.explanation}${accuracyNote} Model scores are not calibrated diagnostic probabilities.`;
  document.querySelector(".results-column").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

document.getElementById("clearButton").addEventListener("click", () => {
  document.getElementById("assessmentForm").reset();
  selectedSymptoms.clear();
  renderSymptoms();
  document.getElementById("resultCard").hidden = true;
  document.getElementById("emptyResults").hidden = false;
  currentResult = null;
});

document.getElementById("saveAssessmentButton").addEventListener("click", async () => {
  if (!currentResult) return;
  try {
    historyRecords.unshift(currentResult);
    historyRecords = historyRecords.slice(0, 50);
    await saveEncryptedHistory();
    renderHistory();
    showToast("Assessment saved encrypted on this device");
  } catch (error) {
    showToast(error.message || "Could not save this assessment.");
  }
});

function renderHistory() {
  const list = document.getElementById("historyList");
  if (!historyRecords.length) {
    list.innerHTML = '<div class="history-empty"><span>○</span><p>No saved assessments yet.</p></div>';
    return;
  }
  list.innerHTML = historyRecords.map((item) => `
    <article class="history-item">
      <div class="history-avatar">${escapeHtml(item.patientName?.charAt(0)?.toUpperCase() || "?")}</div>
      <div class="history-details">
        <strong>${escapeHtml(item.patientName)}</strong>
        <span>${escapeHtml(item.symptoms.join(", "))}</span>
      </div>
      <div class="history-meta">
        <span>${escapeHtml(item.diagnoses?.[0]?.name || "Unspecified")}</span>
        <time>${new Date(item.createdAt).toLocaleString()}</time>
      </div>
    </article>
  `).join("");
}

document.getElementById("clearHistoryButton").addEventListener("click", () => {
  if (!confirm("Clear all locally saved assessments?")) return;
  historyRecords = [];
  localStorage.removeItem(ENCRYPTED_HISTORY_KEY);
  localStorage.removeItem("cliniq-history");
  renderHistory();
  showToast("History cleared");
});

document.getElementById("logoutButton").addEventListener("click", async () => {
  try {
    if (navigator.onLine) {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: "{}"
      });
      if (!response.ok) console.error("The local server did not confirm logout.");
    }
  } catch (error) {
    if (navigator.onLine) console.error("Could not invalidate the local login session.", error);
  }

  historyKey = null;
  historyRecords = [];
  browserModel = null;
  currentResult = null;
  selectedSymptoms.clear();
  document.getElementById("assessmentForm").reset();
  document.getElementById("resultCard").hidden = true;
  document.getElementById("emptyResults").hidden = false;
  renderHistory();
  document.getElementById("recordText").value = "";
  document.getElementById("summaryOutput").innerHTML = '<div class="empty-icon">≡</div><p>A concise summary will appear here.</p>';
  document.getElementById("appShell").hidden = true;
  document.getElementById("authGate").hidden = false;
  document.getElementById("loginForm").reset();
  const localCredential = getOfflineCredential();
  if (localCredential) document.getElementById("loginUsername").value = localCredential.username;
  setAuthPanel("login", "App locked. Sign in online or use this browser's saved offline sign-in.");
});

document.getElementById("recordFile").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) {
    showToast("Choose a record smaller than 2 MB");
    return;
  }
  document.getElementById("recordText").value = await file.text();
  showToast(`Loaded ${file.name}`);
});

document.getElementById("loadSamplePatientButton").addEventListener("click", () => {
  const sample = window.CliniqSamples.patients[Math.floor(Math.random() * window.CliniqSamples.patients.length)];
  document.getElementById("patientName").value = sample.name;
  document.getElementById("patientAge").value = sample.age;
  document.getElementById("patientSex").value = sample.sex;
  document.getElementById("observations").value = sample.observations;
  selectedSymptoms.clear();
  sample.symptoms.forEach((symptom) => selectedSymptoms.add(normalizeText(symptom)));
  renderSymptoms();
  showToast("Loaded a fictional sample patient");
});

document.getElementById("loadSampleRecordButton").addEventListener("click", () => {
  const sample = window.CliniqSamples.records[Math.floor(Math.random() * window.CliniqSamples.records.length)];
  document.getElementById("recordText").value = sample;
  showToast("Loaded a fictional sample record");
});

document.getElementById("summarizeButton").addEventListener("click", () => {
  const text = document.getElementById("recordText").value;
  if (!text.trim()) {
    showToast("Add or upload record text");
    return;
  }
  const summary = engine.summarizeRecord(text);
  const section = (title, items) => `
    <section class="summary-section">
      <h3>${title}</h3>
      ${items.length ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "<p>No information detected.</p>"}
    </section>`;
  document.getElementById("summaryOutput").className = "summary-output";
  document.getElementById("summaryOutput").innerHTML = `
    ${section("Concise summary", [summary.summary])}
    ${section("Key findings", summary.keyFacts)}
    ${section("Medication / treatment", summary.medication)}
    ${section("Follow-up", summary.followUp)}
  `;
});

function updateNetworkStatus() {
  const status = document.getElementById("networkStatus");
  status.innerHTML = `<span></span>${navigator.onLine ? "Online" : "Offline mode"}`;
  status.classList.toggle("offline", !navigator.onLine);
}

async function updateModelStatus() {
  const status = document.getElementById("modelStatus");
  try {
    const response = await fetch("/api/model");
    if (!response.ok) throw new Error("The model has not been trained yet.");
    browserModel = await response.json();
    const model = browserModel.metadata;
    status.textContent = `Model: ${model.name}`;
    status.classList.add("ready");
    status.title = `Trained on ${model.dataset}. Held-out accuracy: ${Math.round(model.test_accuracy * 100)}%.`;
  } catch {
    status.textContent = "Local model not loaded";
    status.classList.remove("ready");
    status.title = "Connect once to the local model server to load/train the model.";
  }
}
window.addEventListener("online", updateNetworkStatus);
window.addEventListener("offline", updateNetworkStatus);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js")
      .catch((error) => {
        console.error("Offline caching could not be enabled", error);
        document.getElementById("authMessage").textContent =
          `Offline caching could not be enabled: ${error.message}`;
      });
  });
}

renderSymptoms();
updateNetworkStatus();
initializeAuth();
