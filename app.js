const engine = window.CliniqEngine;

const symptomList = document.getElementById("symptomList");
const selectedSymptoms = new Set();
let currentResult = null;
let browserModel = null;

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

document.getElementById("saveAssessmentButton").addEventListener("click", () => {
  if (!currentResult) return;
  const history = JSON.parse(localStorage.getItem("cliniq-history") || "[]");
  history.unshift(currentResult);
  localStorage.setItem("cliniq-history", JSON.stringify(history.slice(0, 50)));
  renderHistory();
  showToast("Assessment saved locally");
});

function renderHistory() {
  const history = JSON.parse(localStorage.getItem("cliniq-history") || "[]");
  const list = document.getElementById("historyList");
  if (!history.length) {
    list.innerHTML = '<div class="history-empty"><span>○</span><p>No saved assessments yet.</p></div>';
    return;
  }
  list.innerHTML = history.map((item) => `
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
  localStorage.removeItem("cliniq-history");
  renderHistory();
  showToast("History cleared");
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
    status.textContent = "Local browser model ready";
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
      .then(() => navigator.serviceWorker.ready)
      .then(() => updateModelStatus())
      .catch((error) => {
        console.error("Offline caching could not be enabled", error);
        document.getElementById("modelStatus").title = `Offline model caching is unavailable: ${error.message}`;
      });
  });
}

renderSymptoms();
renderHistory();
updateNetworkStatus();
updateModelStatus();
