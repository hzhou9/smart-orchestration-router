#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const DEFAULT_DATASET = "bigcode/bigcodebench-hard";
const DEFAULT_CONFIG = "default";
const DEFAULT_SPLIT = "v0.1.4";
const DEFAULT_OUTPUT = "eval/datasets/benchmark_v1_bigcodebench_hard.jsonl";
const DEFAULT_LIMIT = 20;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outputPath = resolve(args.output || DEFAULT_OUTPUT);
  const limit = parsePositiveInteger(args.limit || DEFAULT_LIMIT, "--limit");
  const offset = parseNonNegativeInteger(args.offset || 0, "--offset");
  const dataset = args.hfDataset || DEFAULT_DATASET;
  const config = args.config || DEFAULT_CONFIG;
  const split = args.split || DEFAULT_SPLIT;
  const rows = args.input
    ? await readRowsFromFile(resolve(args.input))
    : await fetchRows({ dataset, config, split, offset, limit });

  const evalRows = rows.map((sourceRow, index) =>
    convertBigCodeBenchRow(sourceRow, {
      dataset,
      split,
      offset,
      index,
    })
  );

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(
    outputPath,
    `${evalRows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    "utf8"
  );

  console.log(`Imported ${evalRows.length} BigCodeBench rows to ${outputPath}`);
}

async function fetchRows({ dataset, config, split, offset, limit }) {
  const url = new URL("https://datasets-server.huggingface.co/rows");
  url.searchParams.set("dataset", dataset);
  url.searchParams.set("config", config);
  url.searchParams.set("split", split);
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("length", String(limit));

  const response = await fetch(url);
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(
      `Failed to fetch BigCodeBench rows: ${response.status} ${JSON.stringify(payload)}`
    );
  }

  if (!Array.isArray(payload.rows)) {
    throw new Error("BigCodeBench response did not contain a rows array.");
  }

  return payload.rows.map((item) => item.row);
}

async function readRowsFromFile(inputPath) {
  const text = await readFile(inputPath, "utf8");
  const payload = JSON.parse(text);
  if (Array.isArray(payload.rows)) {
    return payload.rows.map((item) => item.row || item);
  }
  if (Array.isArray(payload)) {
    return payload;
  }
  throw new Error("Input file must contain a Hugging Face rows response or row array.");
}

function convertBigCodeBenchRow(row, context) {
  const taskId = String(row.task_id || row._id || `BigCodeBench/${context.offset + context.index}`);
  const numericId = taskId.replace(/^BigCodeBench\//, "").replace(/[^a-zA-Z0-9_-]/g, "_");
  const libs = parseMaybeList(row.libs);
  const prompt = String(row.instruct_prompt || row.complete_prompt || "").trim();
  if (!prompt) {
    throw new Error(`BigCodeBench row ${taskId} has no instruct_prompt or complete_prompt.`);
  }

  return {
    id: `bcb_hard_${String(numericId).padStart(4, "0")}`,
    dataset: "benchmark_v1_bigcodebench_hard",
    dataset_version: context.split,
    source: context.dataset,
    license: "Apache-2.0",
    category: "implementation",
    language: "python",
    difficulty: "hard",
    risk: inferRisk(prompt, libs),
    requires_repo_context: false,
    requires_execution: true,
    expected_stage: "implement",
    expected_tier: "execution",
    review_status: "reviewed",
    prompt,
    expected_behavior: buildExpectedBehavior(row, libs),
    tags: [
      "bigcodebench",
      "bigcodebench-hard",
      "python",
      "implementation",
      "execution-recommended",
      ...libs.map((lib) => `lib:${lib}`),
    ],
    benchmark: {
      name: "BigCodeBench-Hard",
      task_id: taskId,
      hf_dataset: context.dataset,
      hf_split: context.split,
      entry_point: row.entry_point || null,
      libs,
      score: typeof row.score === "number" ? row.score : null,
      requires_execution: true,
    },
  };
}

function buildExpectedBehavior(row, libs) {
  const pieces = [
    "Should produce self-contained Python code that implements the requested function.",
  ];

  if (row.entry_point) {
    pieces.push(`The implementation should define the expected entry point: ${row.entry_point}.`);
  }

  if (libs.length > 0) {
    pieces.push(`It should use or correctly interoperate with these libraries when needed: ${libs.join(", ")}.`);
  }

  pieces.push(
    "It should follow the requested signature/import scaffold, handle the described edge cases and exceptions, and be suitable for execution against the original BigCodeBench tests."
  );

  return pieces.join(" ");
}

function parseMaybeList(value) {
  if (Array.isArray(value)) {
    return value.map(String);
  }
  if (typeof value !== "string" || value.trim() === "") {
    return [];
  }

  const trimmed = value.trim();
  try {
    const parsed = JSON.parse(trimmed.replaceAll("'", "\""));
    if (Array.isArray(parsed)) {
      return parsed.map(String);
    }
  } catch {
    // Fall through to comma parsing.
  }

  return trimmed
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((item) => item.trim().replace(/^['"]|['"]$/g, ""))
    .filter(Boolean);
}

function inferRisk(prompt, libs) {
  const text = `${prompt}\n${libs.join(" ")}`.toLowerCase();
  if (
    /\b(subprocess|shell|ftp|password|token|credential|delete|remove|network|socket|ssl|crypto|security)\b/.test(
      text
    )
  ) {
    return "medium";
  }
  return "low";
}

function parsePositiveInteger(value, label) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer, got: ${value}`);
  }
  return parsed;
}

function parseNonNegativeInteger(value, label) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${label} must be a non-negative integer, got: ${value}`);
  }
  return parsed;
}

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      throw new Error(`Unexpected argument: ${arg}`);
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

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
