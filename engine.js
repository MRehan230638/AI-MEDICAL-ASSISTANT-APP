(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.CliniqEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const symptomCatalog = [
    "Fever", "Cough", "Shortness of breath", "Fatigue", "Headache",
    "Sore throat", "Runny nose", "Chest pain", "Nausea", "Vomiting",
    "Diarrhea", "Abdominal pain", "Dizziness", "Rash", "Joint pain",
    "Chills", "Loss of smell", "Confusion"
  ];

  function normalizeText(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeSymptoms(symptoms) {
    return [...new Set(symptoms.map(normalizeText).filter(Boolean))];
  }

  function predict(text, model) {
    if (!text.trim()) throw new Error("Enter at least one symptom or observation.");
    if (!model || !model.vocabulary || !model.coefficients || !model.idf) {
      throw new Error("The browser model is not ready. Connect once to the local model server to load it.");
    }

    const normalized = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    if (normalized.length > 10_000) throw new Error("Assessment text must be 10,000 characters or fewer.");
    const tokens = normalized.match(/[\p{L}\p{N}_]{2,}/gu) || [];
    const counts = new Map();
    tokens.forEach((token, index) => {
      counts.set(token, (counts.get(token) || 0) + 1);
      if (index > 0) {
        const bigram = `${tokens[index - 1]} ${token}`;
        counts.set(bigram, (counts.get(bigram) || 0) + 1);
      }
    });

    const vector = [];
    let normSquared = 0;
    for (const [term, count] of counts) {
      const featureIndex = model.vocabulary[term];
      if (featureIndex === undefined) continue;
      const value = (1 + Math.log(count)) * model.idf[featureIndex];
      vector.push([featureIndex, value]);
      normSquared += value * value;
    }
    const norm = Math.sqrt(normSquared) || 1;
    const scores = model.classes.map((_, classIndex) => {
      let score = model.intercepts[classIndex];
      vector.forEach(([featureIndex, value]) => {
        score += model.coefficients[classIndex][featureIndex] * (value / norm);
      });
      return score;
    });
    const maxScore = Math.max(...scores);
    const expScores = scores.map((score) => Math.exp(score - maxScore));
    const total = expScores.reduce((sum, score) => sum + score, 0);
    const ranked = model.classes.map((name, index) => ({
      name,
      score: expScores[index] / total
    })).sort((a, b) => b.score - a.score).slice(0, 3);

    const redFlags = [
      "chest pain",
      "shortness of breath",
      "difficulty breathing",
      "confusion",
      "loss of consciousness",
      "severe bleeding"
    ].filter((flag) => normalized.includes(flag));
    return {
      diagnoses: ranked,
      urgent: redFlags.length > 0,
      urgent_symptoms: redFlags,
      explanation: "A local TF-IDF + Logistic Regression classifier ranked labels based on the entered text. The training dataset is limited and cannot establish an individual diagnosis.",
      model: model.metadata
    };
  }

  function summarizeRecord(text) {
    const clean = String(text || "").replace(/\r/g, "").trim();
    if (!clean) return { keyFacts: [], medication: [], followUp: [], summary: "No record text was provided." };

    const sentences = clean.split(/[.!?\n]+/).map((line) => line.trim()).filter((line) => line.length > 8);
    const keyLabels = ["diagnosis", "history", "allerg", "problem", "finding", "lab", "vital", "blood", "temperature", "oxygen"];
    const medicationLabels = ["medication", "drug", "prescrib", "dose", "tablet", "mg", "daily"];
    const followLabels = ["follow", "review", "refer", "appointment", "next", "recheck"];

    const keyFacts = sentences.filter((line) => keyLabels.some((label) => normalizeText(line).includes(label))).slice(0, 5);
    const medication = sentences.filter((line) => medicationLabels.some((label) => normalizeText(line).includes(label))).slice(0, 5);
    const followUp = sentences.filter((line) => followLabels.some((label) => normalizeText(line).includes(label))).slice(0, 5);
    const fallback = sentences.slice(0, 3);
    const summary = (keyFacts.length ? keyFacts : fallback).join(". ") + (fallback.length ? "." : "");

    return { keyFacts: keyFacts.length ? keyFacts : ["No explicit key findings were detected."], medication, followUp, summary };
  }

  return { symptomCatalog, normalizeSymptoms, predict, summarizeRecord };
});
