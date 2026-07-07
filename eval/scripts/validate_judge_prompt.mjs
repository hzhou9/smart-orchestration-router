#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const promptPath = resolve(
  process.argv[2] || "eval/prompts/judge_pairwise.md"
);
const text = readFileSync(promptPath, "utf8");

const requiredSnippets = [
  "Return JSON only",
  "baseline_score",
  "candidate_score",
  "relative_score",
  "winner",
  "baseline_strengths",
  "candidate_strengths",
  "candidate_weaknesses",
  "Correctness",
  "Completeness",
  "Code quality",
  "Maintainability",
  "Risk awareness",
  "Instruction following",
  "{{prompt}}",
  "{{expected_behavior}}",
  "{{baseline_response}}",
  "{{candidate_response}}",
];

const missing = requiredSnippets.filter((snippet) => !text.includes(snippet));

if (missing.length > 0) {
  console.error("Judge prompt validation failed. Missing:");
  for (const snippet of missing) {
    console.error(`- ${snippet}`);
  }
  process.exit(1);
}

console.log(`Judge prompt validation passed: ${promptPath}`);
