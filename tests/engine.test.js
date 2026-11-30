const test = require("node:test");
const assert = require("node:assert/strict");
const engine = require("../engine.js");

test("normalizes and deduplicates symptoms", () => {
  assert.deepEqual(engine.normalizeSymptoms([" Fever ", "Fever", "cough"]), ["fever", "cough"]);
});

test("runs local TF-IDF logistic regression ranking and marks red flags", () => {
  const model = {
    metadata: { name: "test model" },
    vocabulary: { fever: 0, cough: 1 },
    idf: [1, 1],
    classes: ["cold", "other"],
    coefficients: [[2, 0], [0, 1]],
    intercepts: [0, 0]
  };
  const result = engine.predict("Fever, cough and chest pain", model);
  assert.equal(result.diagnoses[0].name, "cold");
  assert.equal(result.urgent, true);
  assert.deepEqual(result.urgent_symptoms, ["chest pain"]);
});

test("summarizes key findings and medication text", () => {
  const record = "Diagnosis: hypertension. Medication: lisinopril 10 mg daily. Follow-up in 2 weeks.";
  const result = engine.summarizeRecord(record);
  assert.ok(result.keyFacts.length);
  assert.ok(result.medication.length);
  assert.ok(result.followUp.length);
});
