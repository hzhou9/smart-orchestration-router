#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = parseArgs(process.argv.slice(2));
const datasetPath = resolve(args.dataset || args._[0] || "eval/datasets/coding_cases.jsonl");
const strictMetadata = args.strictMetadata === "true";
const minCases = args.minCases === undefined ? 100 : Number(args.minCases);
const requiredFields = ["id", "category", "prompt", "expected_behavior"];
const strictMetadataFields = [
  "dataset",
  "dataset_version",
  "source",
  "license",
  "difficulty",
  "risk",
  "requires_repo_context",
  "requires_execution",
  "expected_stage",
  "expected_tier",
  "review_status",
];
const difficulties = new Set(["easy", "medium", "hard"]);
const risks = new Set(["low", "medium", "high"]);
const reviewStatuses = new Set(["draft", "reviewed", "deprecated"]);
const lines = readFileSync(datasetPath, "utf8")
  .split("\n")
  .filter((line) => line.trim().length > 0);

const ids = new Set();
const categoryCounts = new Map();
const datasetCounts = new Map();
const sourceCounts = new Map();
const reviewStatusCounts = new Map();
const warningRows = [];
const errors = [];

lines.forEach((line, index) => {
  let row;
  try {
    row = JSON.parse(line);
  } catch (error) {
    errors.push(`Line ${index + 1}: invalid JSON (${error.message})`);
    return;
  }

  for (const field of requiredFields) {
    if (typeof row[field] !== "string" || row[field].trim() === "") {
      errors.push(`Line ${index + 1}: missing or empty field "${field}"`);
    }
  }

  if (row.id) {
    if (ids.has(row.id)) {
      errors.push(`Line ${index + 1}: duplicate id "${row.id}"`);
    }
    ids.add(row.id);
  }

  if (row.tags !== undefined && !Array.isArray(row.tags)) {
    errors.push(`Line ${index + 1}: tags must be an array when present`);
  }

  const shouldValidateStrictMetadata =
    strictMetadata ||
    row.review_status === "reviewed" ||
    (row.dataset !== undefined && row.dataset !== "internal_mvp");

  if (shouldValidateStrictMetadata) {
    validateStrictMetadata(row, index + 1);
  } else {
    const missingMetadata = strictMetadataFields.filter(
      (field) => row[field] === undefined
    );
    if (missingMetadata.length > 0) {
      warningRows.push(index + 1);
    }
  }

  if (row.difficulty !== undefined && !difficulties.has(row.difficulty)) {
    errors.push(
      `Line ${index + 1}: difficulty must be easy, medium, or hard when present`
    );
  }

  if (row.risk !== undefined && !risks.has(row.risk)) {
    errors.push(`Line ${index + 1}: risk must be low, medium, or high when present`);
  }

  if (row.review_status !== undefined && !reviewStatuses.has(row.review_status)) {
    errors.push(
      `Line ${index + 1}: review_status must be draft, reviewed, or deprecated when present`
    );
  }

  for (const field of ["requires_repo_context", "requires_execution"]) {
    if (row[field] !== undefined && typeof row[field] !== "boolean") {
      errors.push(`Line ${index + 1}: ${field} must be boolean when present`);
    }
  }

  if (row.category) {
    categoryCounts.set(row.category, (categoryCounts.get(row.category) || 0) + 1);
  }
  increment(datasetCounts, row.dataset || "internal_mvp");
  increment(sourceCounts, row.source || "internal");
  increment(reviewStatusCounts, row.review_status || "draft");
});

if (!Number.isInteger(minCases) || minCases < 0) {
  errors.push(`--min-cases must be a non-negative integer; got ${args.minCases}`);
} else if (lines.length < minCases) {
  errors.push(`Dataset must contain at least ${minCases} cases; found ${lines.length}`);
}

if (errors.length > 0) {
  console.error("Dataset validation failed:");
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

console.log(`Dataset validation passed: ${lines.length} cases`);
for (const [category, count] of [...categoryCounts.entries()].sort()) {
  console.log(`- ${category}: ${count}`);
}
console.log(`Datasets: ${formatCounts(datasetCounts)}`);
console.log(`Sources: ${formatCounts(sourceCounts)}`);
console.log(`Review statuses: ${formatCounts(reviewStatusCounts)}`);
if (warningRows.length > 0) {
  console.warn(
    `Metadata warning: ${warningRows.length} legacy/draft rows are missing full metadata. Use --strict-metadata true for curated datasets.`
  );
}

function validateStrictMetadata(row, lineNumber) {
  for (const field of strictMetadataFields) {
    if (
      row[field] === undefined ||
      (typeof row[field] === "string" && row[field].trim() === "")
    ) {
      errors.push(`Line ${lineNumber}: missing required metadata field "${field}"`);
    }
  }
}

function increment(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

function formatCounts(map) {
  return [...map.entries()]
    .sort()
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");
}

function parseArgs(argv) {
  const parsed = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      parsed._.push(arg);
      continue;
    }
    const key = toCamelCase(arg.slice(2));
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${arg}`);
    }
    parsed[key] = value;
    index += 1;
  }
  return parsed;
}

function toCamelCase(value) {
  return value.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}
