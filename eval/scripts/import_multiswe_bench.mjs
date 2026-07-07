#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const DEFAULT_URL =
  "https://huggingface.co/datasets/ByteDance-Seed/Multi-SWE-bench-flash/resolve/main/multi_swe_bench_flash.jsonl";
const DEFAULT_OUTPUT = "eval/datasets/benchmark_v1_multiswe_flash.jsonl";
const DEFAULT_LIMIT = 20;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outputPath = resolve(args.output || DEFAULT_OUTPUT);
  const limit = parsePositiveInteger(args.limit || DEFAULT_LIMIT, "--limit");
  const maxScan = parsePositiveInteger(args.maxScan || 300, "--max-scan");
  const strategy = args.strategy || "first";
  const sourceUrl = args.url || DEFAULT_URL;
  const rows = args.input
    ? await readJsonlRows(resolve(args.input), strategy === "diverse" ? maxScan : limit)
    : await streamRemoteJsonlRows(
        sourceUrl,
        strategy === "diverse" ? maxScan : limit
      );
  const selectedRows =
    strategy === "diverse" ? selectDiverseRows(rows, limit) : rows.slice(0, limit);

  const evalRows = selectedRows.map((sourceRow, index) =>
    convertMultiSweRow(sourceRow, { sourceUrl, index })
  );

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(
    outputPath,
    `${evalRows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    "utf8"
  );

  console.log(
    `Imported ${evalRows.length} Multi-SWE-bench rows to ${outputPath} using ${strategy} strategy`
  );
}

async function streamRemoteJsonlRows(url, limit) {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Failed to fetch Multi-SWE-bench JSONL: ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const rows = [];
  let buffer = "";

  while (rows.length < limit) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (!line.trim()) {
        continue;
      }
      rows.push(JSON.parse(line));
      if (rows.length >= limit) {
        await reader.cancel();
        break;
      }
    }
  }

  if (rows.length < limit && buffer.trim()) {
    rows.push(JSON.parse(buffer));
  }

  if (rows.length < limit) {
    throw new Error(`Only read ${rows.length} rows from Multi-SWE-bench.`);
  }

  return rows;
}

function selectDiverseRows(rows, limit) {
  const selected = [];
  const selectedKeys = new Set();
  const selectedRepos = new Set();
  const selectedLanguages = new Map();

  for (const row of rows) {
    const key = rowKey(row);
    if (selectedKeys.has(key)) {
      continue;
    }
    const repo = `${row.org || "unknown"}/${row.repo || "unknown"}`;
    if (selectedRepos.has(repo)) {
      continue;
    }
    selected.push(row);
    selectedKeys.add(key);
    selectedRepos.add(repo);
    const language = inferLanguage(row);
    selectedLanguages.set(language, (selectedLanguages.get(language) || 0) + 1);
    if (selected.length >= limit) {
      return selected;
    }
  }

  for (const row of rows) {
    const key = rowKey(row);
    if (selectedKeys.has(key)) {
      continue;
    }
    const language = inferLanguage(row);
    if ((selectedLanguages.get(language) || 0) >= Math.ceil(limit / 3)) {
      continue;
    }
    selected.push(row);
    selectedKeys.add(key);
    selectedLanguages.set(language, (selectedLanguages.get(language) || 0) + 1);
    if (selected.length >= limit) {
      return selected;
    }
  }

  for (const row of rows) {
    const key = rowKey(row);
    if (selectedKeys.has(key)) {
      continue;
    }
    selected.push(row);
    selectedKeys.add(key);
    if (selected.length >= limit) {
      return selected;
    }
  }

  if (selected.length < limit) {
    throw new Error(
      `Only selected ${selected.length} diverse rows from ${rows.length} scanned rows. Increase --max-scan.`
    );
  }

  return selected;
}

async function readJsonlRows(inputPath, limit) {
  const text = await readFile(inputPath, "utf8");
  return text
    .split("\n")
    .filter((line) => line.trim())
    .slice(0, limit)
    .map((line) => JSON.parse(line));
}

function convertMultiSweRow(row, context) {
  const language = inferLanguage(row);
  const instanceId = [
    row.org,
    row.repo,
    row.number,
  ]
    .filter(Boolean)
    .join("__")
    .replace(/[^a-zA-Z0-9_-]/g, "_");
  const issue = firstIssue(row);

  return {
    id: `mswe_flash_${String(instanceId || context.index + 1).padStart(4, "0")}`,
    dataset: "benchmark_v1_multiswe_flash",
    dataset_version: "flash",
    source: "ByteDance-Seed/Multi-SWE-bench-flash",
    license: "Apache-2.0",
    category: "implementation",
    language,
    difficulty: "hard",
    risk: "medium",
    requires_repo_context: true,
    requires_execution: true,
    expected_stage: "implement",
    expected_tier: "premium",
    review_status: "reviewed",
    prompt: buildPrompt(row, issue),
    expected_behavior:
      "Should identify the likely repository changes needed to resolve the issue and provide a coherent patch-oriented implementation plan or diff. Canonical evaluation requires applying a patch in the original Multi-SWE-bench harness.",
    tags: [
      "multi-swe-bench",
      "issue-resolving",
      "repo-context",
      "patch-generation",
      `language:${language}`,
      `repo:${row.repo || "unknown"}`,
    ],
    benchmark: {
      name: "Multi-SWE-bench Flash",
      org: row.org || null,
      repo: row.repo || null,
      number: row.number || null,
      state: row.state || null,
      issue_number: issue?.number || null,
      requires_execution: true,
      requires_repo_context: true,
    },
  };
}

function buildPrompt(row, issue) {
  return [
    "Resolve this repository issue. Provide a patch-oriented answer.",
    "If exact file edits are not possible from the prompt alone, explain the likely files/functions to inspect and the concrete change needed.",
    "",
    `Repository: ${row.org || "unknown"}/${row.repo || "unknown"}`,
    `Pull request / instance number: ${row.number || "unknown"}`,
    `Title: ${row.title || issue?.title || "Untitled"}`,
    "",
    "Issue:",
    issue?.body || row.body || "",
    "",
    row.hints ? `Hints:\n${row.hints}` : "",
  ]
    .filter((part) => String(part).trim().length > 0)
    .join("\n");
}

function firstIssue(row) {
  if (Array.isArray(row.resolved_issues) && row.resolved_issues.length > 0) {
    return row.resolved_issues[0];
  }
  return null;
}

function inferLanguage(row) {
  const repoText = `${row.repo || ""} ${row.org || ""}`.toLowerCase();
  const patchText = `${row.fix_patch || ""}\n${row.test_patch || ""}`.toLowerCase();
  if (/\.ts\b|\.tsx\b|typescript/.test(patchText)) return "typescript";
  if (/\.js\b|\.jsx\b|javascript/.test(patchText)) return "javascript";
  if (/\.go\b|golang|go-/.test(patchText)) return "go";
  if (/\.rs\b|rust/.test(patchText)) return "rust";
  if (/\.java\b|java/.test(patchText)) return "java";
  if (/\.(c|h)\b|\/src\//.test(patchText)) return "c";
  if (/\.(cc|cpp|cxx|hpp)\b|c\+\+/.test(patchText)) return "cpp";
  if (/go/.test(repoText)) return "go";
  return "unknown";
}

function rowKey(row) {
  return [row.org, row.repo, row.number].filter(Boolean).join("/");
}

function parsePositiveInteger(value, label) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer, got: ${value}`);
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
