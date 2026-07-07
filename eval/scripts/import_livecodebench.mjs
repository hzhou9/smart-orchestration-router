#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const DEFAULT_DATASET = "livecodebench/code_generation";
const DEFAULT_CONFIG = "default";
const DEFAULT_SPLIT = "test";
const DEFAULT_OUTPUT = "eval/datasets/benchmark_v1_livecodebench_codegen.jsonl";
const DEFAULT_LIMIT = 20;
const DEFAULT_FETCH_LIMIT = 80;
const DEFAULT_MAX_PROMPT_CHARS = 12000;
const execFileAsync = promisify(execFile);

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outputPath = resolve(args.output || DEFAULT_OUTPUT);
  const limit = parsePositiveInteger(args.limit || DEFAULT_LIMIT, "--limit");
  const fetchLimit = parsePositiveInteger(
    args.fetchLimit || Math.max(DEFAULT_FETCH_LIMIT, limit),
    "--fetch-limit"
  );
  const offset = parseNonNegativeInteger(args.offset || 0, "--offset");
  const maxPromptChars = parsePositiveInteger(
    args.maxPromptChars || DEFAULT_MAX_PROMPT_CHARS,
    "--max-prompt-chars"
  );
  const dataset = args.hfDataset || DEFAULT_DATASET;
  const config = args.config || DEFAULT_CONFIG;
  const split = args.split || DEFAULT_SPLIT;
  const rows = args.input
    ? await readRowsFromFile(resolve(args.input))
    : await fetchPagedRows({
        dataset,
        config,
        split,
        offset,
        fetchLimit,
        batchSize: parsePositiveInteger(args.batchSize || 5, "--batch-size"),
        useCurl: args.useCurl === "true",
      });

  const evalRows = [];
  for (const [index, sourceRow] of rows.entries()) {
    const converted = convertLiveCodeBenchRow(sourceRow, {
      dataset,
      split,
      offset,
      index,
    });
    if (converted.prompt.length <= maxPromptChars) {
      evalRows.push(converted);
    }
    if (evalRows.length >= limit) {
      break;
    }
  }

  if (evalRows.length < limit) {
    throw new Error(
      `Only found ${evalRows.length} rows within max prompt length ${maxPromptChars}; try increasing --fetch-limit or --max-prompt-chars.`
    );
  }

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(
    outputPath,
    `${evalRows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    "utf8"
  );

  console.log(`Imported ${evalRows.length} LiveCodeBench rows to ${outputPath}`);
}

async function fetchRows({ dataset, config, split, offset, limit }) {
  const url = new URL("https://datasets-server.huggingface.co/rows");
  url.searchParams.set("dataset", dataset);
  url.searchParams.set("config", config);
  url.searchParams.set("split", split);
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("length", String(limit));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let response;
  try {
    response = await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
  const responseText = await response.text();
  const payload = parseJsonResponse(responseText, response.status);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch LiveCodeBench rows: ${response.status} ${JSON.stringify(payload)}`
    );
  }
  if (!Array.isArray(payload.rows)) {
    throw new Error("LiveCodeBench response did not contain a rows array.");
  }
  return payload.rows.map((item) => item.row);
}

async function fetchRowsWithCurl({ dataset, config, split, offset, limit }) {
  const url = new URL("https://datasets-server.huggingface.co/rows");
  url.searchParams.set("dataset", dataset);
  url.searchParams.set("config", config);
  url.searchParams.set("split", split);
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("length", String(limit));

  const { stdout } = await execFileAsync("curl", ["-fsSL", String(url)], {
    maxBuffer: 256 * 1024 * 1024,
  });
  const payload = parseJsonResponse(stdout, 200);
  if (!Array.isArray(payload.rows)) {
    throw new Error("LiveCodeBench curl response did not contain a rows array.");
  }
  return payload.rows.map((item) => item.row);
}

async function fetchPagedRows({
  dataset,
  config,
  split,
  offset,
  fetchLimit,
  batchSize,
  useCurl,
}) {
  const rows = [];
  for (let currentOffset = offset; rows.length < fetchLimit; currentOffset += batchSize) {
    const nextRows = await (useCurl ? fetchRowsWithCurl : fetchRows)({
      dataset,
      config,
      split,
      offset: currentOffset,
      limit: Math.min(batchSize, fetchLimit - rows.length),
    });
    if (nextRows.length === 0) {
      break;
    }
    rows.push(...nextRows);
  }
  return rows;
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

function convertLiveCodeBenchRow(row, context) {
  const questionId = String(
    row.question_id || `${row.platform || "lcb"}_${context.offset + context.index}`
  );
  const safeId = questionId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const publicTests = parseMaybeJson(row.public_test_cases, []);
  const difficulty = normalizeDifficulty(row.difficulty);
  const prompt = buildPrompt(row);

  return {
    id: `lcb_codegen_${safeId}`,
    dataset: "benchmark_v1_livecodebench_codegen",
    dataset_version: context.split,
    source: context.dataset,
    license: "MIT",
    category: "implementation",
    language: "python",
    difficulty,
    risk: "low",
    requires_repo_context: false,
    requires_execution: true,
    expected_stage: "implement",
    expected_tier: difficulty === "hard" ? "premium" : "execution",
    review_status: "reviewed",
    prompt,
    expected_behavior:
      "Should provide a correct Python 3 solution that reads from standard input and writes to standard output. It should satisfy the problem statement, constraints, sample tests, and hidden LiveCodeBench tests.",
    tags: [
      "livecodebench",
      "code-generation",
      "competitive-programming",
      "python",
      `platform:${row.platform || "unknown"}`,
      `difficulty:${difficulty}`,
    ],
    benchmark: {
      name: "LiveCodeBench Code Generation",
      question_id: questionId,
      platform: row.platform || null,
      contest_id: row.contest_id || null,
      contest_date: row.contest_date || null,
      public_test_count: publicTests.length,
      requires_execution: true,
    },
  };
}

function buildPrompt(row) {
  const parts = [
    "Solve this programming problem in Python 3.",
    "Return only the final code unless a short explanation is necessary.",
    "",
    `Title: ${row.question_title || "Untitled"}`,
    "",
    String(row.question_content || "").trim(),
  ];

  if (row.starter_code && String(row.starter_code).trim()) {
    parts.push("", "Starter code:", "```python", String(row.starter_code).trim(), "```");
  }

  return parts.join("\n");
}

function parseMaybeJson(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function parseJsonResponse(text, status) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(
      `LiveCodeBench API returned non-JSON response with status ${status}: ${text.slice(0, 160)}`
    );
  }
}

function normalizeDifficulty(value) {
  const normalized = String(value || "").toLowerCase();
  if (["easy", "medium", "hard"].includes(normalized)) {
    return normalized;
  }
  return "medium";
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
