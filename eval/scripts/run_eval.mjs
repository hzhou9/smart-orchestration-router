#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { aggregateRun } from "./aggregate_results.mjs";

const REQUIRED_ENV = [
  "BASELINE_API_BASE_URL",
  "BASELINE_API_KEY",
  "BASELINE_MODEL",
  "SMART_ROUTING_API_BASE_URL",
  "SMART_ROUTING_API_KEY",
  "SMART_ROUTING_MODEL",
  "JUDGE_API_BASE_URL",
  "JUDGE_API_KEY",
  "JUDGE_MODEL",
];

const DEFAULT_DATASET = "eval/datasets/coding_cases.jsonl";
const DEFAULT_JUDGE_PROMPT = "eval/prompts/judge_pairwise.md";
const DEFAULT_OUTPUT_DIR = "eval/outputs/runs";
const DEFAULT_BASELINE_API_PATH = "/chat/completions";
const DEFAULT_SMART_ROUTING_API_PATH = "/messages";
const DEFAULT_JUDGE_API_PATH = "/chat/completions";
const DEFAULT_RESPONSE_MAX_TOKENS = null;
const DEFAULT_JUDGE_MAX_TOKENS = 1200;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dryRun = args.dryRun === "true";
  if (!dryRun) {
    validateEnv(REQUIRED_ENV);
  }

  const datasetPaths = normalizeListArg(args.dataset || DEFAULT_DATASET).map((path) =>
    resolve(path)
  );
  const judgePromptPath = resolve(args.judgePrompt || DEFAULT_JUDGE_PROMPT);
  const outputRoot = resolve(args.outputDir || DEFAULT_OUTPUT_DIR);
  const runId = args.runId || createRunId();
  const runDir = join(outputRoot, runId);
  const rawOutputPath = join(runDir, "raw_outputs.jsonl");
  const judgeOutputPath = join(runDir, "judge_results.jsonl");
  const maxCases = args.limit ? Number(args.limit) : undefined;
  const categories = normalizeListArg(args.category);
  const responseMaxTokens = getOptionalIntegerSetting(
    args.responseMaxTokens,
    "EVAL_RESPONSE_MAX_TOKENS",
    DEFAULT_RESPONSE_MAX_TOKENS
  );
  const judgeMaxTokens = getIntegerSetting(
    args.judgeMaxTokens,
    "EVAL_JUDGE_MAX_TOKENS",
    DEFAULT_JUDGE_MAX_TOKENS
  );
  const judgeFailFastConsecutive = getIntegerSetting(
    args.judgeFailFastConsecutive,
    "EVAL_JUDGE_FAIL_FAST_CONSECUTIVE",
    3
  );
  const judgeFailFastTotal = getIntegerSetting(
    args.judgeFailFastTotal,
    "EVAL_JUDGE_FAIL_FAST_TOTAL",
    5
  );
  const judgeMaxRetries = getNonNegativeIntegerSetting(
    args.judgeMaxRetries,
    "EVAL_JUDGE_MAX_RETRIES",
    2
  );

  if (maxCases !== undefined && (!Number.isInteger(maxCases) || maxCases <= 0)) {
    throw new Error(`--limit must be a positive integer, got: ${args.limit}`);
  }

  const cases = await readDatasets(datasetPaths);
  validateUniqueCaseIds(cases);
  const filteredCases =
    categories.length > 0
      ? cases.filter((testCase) => categories.includes(testCase.category))
      : cases;
  if (filteredCases.length === 0) {
    throw new Error(`No eval cases matched categories: ${categories.join(", ")}`);
  }
  const selectedCases = maxCases ? filteredCases.slice(0, maxCases) : filteredCases;
  const judgePromptTemplate = await readFile(judgePromptPath, "utf8");

  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "run_config.json"),
    `${JSON.stringify(
      {
        run_id: runId,
        datasets: datasetPaths,
        dataset: datasetPaths.length === 1 ? datasetPaths[0] : null,
        judge_prompt: judgePromptPath,
        categories: categories.length > 0 ? categories : null,
        case_count: selectedCases.length,
        created_at: new Date().toISOString(),
        dry_run: dryRun,
        response_max_tokens: responseMaxTokens,
        judge_max_tokens: judgeMaxTokens,
        judge_fail_fast_consecutive: judgeFailFastConsecutive,
        judge_fail_fast_total: judgeFailFastTotal,
        judge_max_retries: judgeMaxRetries,
        baseline: {
          api_base_url: process.env.BASELINE_API_BASE_URL || null,
          api_path: getEnv("BASELINE_API_PATH", DEFAULT_BASELINE_API_PATH),
          include_metadata: getBooleanEnv("BASELINE_INCLUDE_METADATA", false),
          token_param: getTokenParam(
            "BASELINE_MAX_TOKENS_PARAM",
            process.env.BASELINE_MODEL || "dry-run-baseline",
            "max_tokens"
          ),
          model: process.env.BASELINE_MODEL || "dry-run-baseline",
        },
        candidate: {
          api_base_url: process.env.SMART_ROUTING_API_BASE_URL || null,
          api_path: getEnv("SMART_ROUTING_API_PATH", DEFAULT_SMART_ROUTING_API_PATH),
          include_metadata: getBooleanEnv("SMART_ROUTING_INCLUDE_METADATA", true),
          token_param: getTokenParam(
            "SMART_ROUTING_MAX_TOKENS_PARAM",
            process.env.SMART_ROUTING_MODEL || "smart-coding-balanced",
            "max_tokens"
          ),
          model: process.env.SMART_ROUTING_MODEL || "smart-coding-balanced",
        },
        judge: {
          api_base_url: process.env.JUDGE_API_BASE_URL || null,
          api_path: getEnv("JUDGE_API_PATH", DEFAULT_JUDGE_API_PATH),
          include_metadata: getBooleanEnv("JUDGE_INCLUDE_METADATA", false),
          token_param: getTokenParam(
            "JUDGE_MAX_TOKENS_PARAM",
            process.env.JUDGE_MODEL || "dry-run-judge",
            "max_tokens"
          ),
          model: process.env.JUDGE_MODEL || "dry-run-judge",
        },
      },
      null,
      2
    )}\n`,
    "utf8"
  );

  const stream = createWriteStream(rawOutputPath, { flags: "w" });
  const judgeStream = createWriteStream(judgeOutputPath, { flags: "w" });
  let consecutiveJudgeFailures = 0;
  let totalJudgeFailures = 0;
  try {
    for (const [index, testCase] of selectedCases.entries()) {
      const baselineSessionId = `${runId}_${testCase.id}_baseline`;
      const candidateSessionId = `${runId}_${testCase.id}_smart`;
      const judgeSessionId = `${runId}_${testCase.id}_judge`;

      console.log(
        `[${index + 1}/${selectedCases.length}] ${testCase.id} (${testCase.category})`
      );

      const [baseline, candidate] = await Promise.all([
        dryRun
          ? mockVariant("baseline", process.env.BASELINE_MODEL || "dry-run-baseline", baselineSessionId)
          : callVariant({
              variant: "baseline",
              baseUrl: process.env.BASELINE_API_BASE_URL,
              apiPath: getEnv("BASELINE_API_PATH", DEFAULT_BASELINE_API_PATH),
              apiKey: process.env.BASELINE_API_KEY,
              model: process.env.BASELINE_MODEL,
              includeMetadata: getBooleanEnv("BASELINE_INCLUDE_METADATA", false),
              tokenParam: getTokenParam(
                "BASELINE_MAX_TOKENS_PARAM",
                process.env.BASELINE_MODEL,
                "max_tokens"
              ),
              maxTokens: responseMaxTokens,
              testCase,
              runId,
              sessionId: baselineSessionId,
            }),
        dryRun
          ? mockVariant("smart", process.env.SMART_ROUTING_MODEL || "smart-coding-balanced", candidateSessionId)
          : callVariant({
              variant: "smart",
              baseUrl: process.env.SMART_ROUTING_API_BASE_URL,
              apiPath: getEnv("SMART_ROUTING_API_PATH", DEFAULT_SMART_ROUTING_API_PATH),
              apiKey: process.env.SMART_ROUTING_API_KEY,
              model: process.env.SMART_ROUTING_MODEL,
              includeMetadata: getBooleanEnv("SMART_ROUTING_INCLUDE_METADATA", true),
              tokenParam: getTokenParam(
                "SMART_ROUTING_MAX_TOKENS_PARAM",
                process.env.SMART_ROUTING_MODEL,
                "max_tokens"
              ),
              maxTokens: responseMaxTokens,
              testCase,
              runId,
              sessionId: candidateSessionId,
            }),
      ]);

      stream.write(
        `${JSON.stringify({
          run_id: runId,
          case_id: testCase.id,
          category: testCase.category,
          language: testCase.language,
          case_metadata: getCaseMetadata(testCase),
          tags: testCase.tags || [],
          prompt: testCase.prompt,
          expected_behavior: testCase.expected_behavior,
          baseline,
          candidate,
        })}\n`
      );

      const judge = dryRun
        ? mockJudge(judgeSessionId)
        : await callJudge({
            baseUrl: process.env.JUDGE_API_BASE_URL,
            apiPath: getEnv("JUDGE_API_PATH", DEFAULT_JUDGE_API_PATH),
            apiKey: process.env.JUDGE_API_KEY,
            model: process.env.JUDGE_MODEL,
            includeMetadata: getBooleanEnv("JUDGE_INCLUDE_METADATA", false),
            tokenParam: getTokenParam(
              "JUDGE_MAX_TOKENS_PARAM",
              process.env.JUDGE_MODEL,
              "max_tokens"
            ),
            maxTokens: judgeMaxTokens,
            promptTemplate: judgePromptTemplate,
            testCase,
            baseline,
            candidate,
            runId,
            sessionId: judgeSessionId,
            maxRetries: judgeMaxRetries,
          });

      judgeStream.write(
        `${JSON.stringify({
          run_id: runId,
          case_id: testCase.id,
          category: testCase.category,
          case_metadata: getCaseMetadata(testCase),
          baseline_status: baseline.status,
          candidate_status: candidate.status,
          judge,
        })}\n`
      );

      if (isFatalJudgeFailure(judge)) {
        consecutiveJudgeFailures += 1;
        totalJudgeFailures += 1;
      } else if (judge.status === "success") {
        consecutiveJudgeFailures = 0;
      }

      if (
        !dryRun &&
        (consecutiveJudgeFailures >= judgeFailFastConsecutive ||
          totalJudgeFailures >= judgeFailFastTotal)
      ) {
        const reason =
          consecutiveJudgeFailures >= judgeFailFastConsecutive
            ? `${consecutiveJudgeFailures} consecutive fatal judge provider/request failures`
            : `${totalJudgeFailures} total fatal judge provider/request failures`;
        throw new Error(
          `Stopping eval early after ${reason}. Check JUDGE_API_KEY, JUDGE_API_BASE_URL, quota, model, and JUDGE_MAX_TOKENS_PARAM. Partial outputs were written to ${runDir}.`
        );
      }
    }
  } finally {
    await Promise.all([
      new Promise((resolveStream) => stream.end(resolveStream)),
      new Promise((resolveStream) => judgeStream.end(resolveStream)),
    ]);
  }

  console.log(`Raw outputs written to ${rawOutputPath}`);
  console.log(`Judge results written to ${judgeOutputPath}`);

  const { summaryJsonPath, summaryMdPath } = await aggregateRun(runDir);
  console.log(`Summary JSON written to ${summaryJsonPath}`);
  console.log(`Summary Markdown written to ${summaryMdPath}`);
}

function mockVariant(variant, model, sessionId) {
  return {
    status: "success",
    session_id: sessionId,
    model,
    response: `Dry run ${variant} response.`,
    raw_response: {
      id: `dry_run_${variant}`,
      choices: [
        {
          message: {
            role: "assistant",
            content: `Dry run ${variant} response.`,
          },
        },
      ],
    },
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    },
    latency_ms: 0,
  };
}

function mockJudge(sessionId) {
  return {
    status: "success",
    session_id: sessionId,
    model: process.env.JUDGE_MODEL || "dry-run-judge",
    result: {
      baseline_score: 8,
      candidate_score: 8,
      relative_score: 1,
      winner: "tie",
      reason: "Dry run judge result.",
      baseline_strengths: ["Dry run baseline strength."],
      candidate_strengths: ["Dry run candidate strength."],
      candidate_weaknesses: [],
    },
    raw_response: {
      id: "dry_run_judge",
      choices: [
        {
          message: {
            role: "assistant",
            content: "{\"baseline_score\":8,\"candidate_score\":8,\"relative_score\":1,\"winner\":\"tie\",\"reason\":\"Dry run judge result.\",\"baseline_strengths\":[\"Dry run baseline strength.\"],\"candidate_strengths\":[\"Dry run candidate strength.\"],\"candidate_weaknesses\":[]}",
          },
        },
      ],
    },
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    },
    latency_ms: 0,
  };
}

async function callVariant({
  variant,
  baseUrl,
  apiPath,
  apiKey,
  model,
  includeMetadata,
  tokenParam,
  maxTokens,
  testCase,
  runId,
  sessionId,
}) {
  const startedAt = Date.now();
  const body = {
    model,
    messages: [
      {
        role: "user",
        content: testCase.prompt,
      },
    ],
    temperature: 0,
  };
  if (maxTokens !== null && maxTokens !== undefined) {
    body[tokenParam] = maxTokens;
  }

  if (includeMetadata) {
    body.metadata = {
      user_id: sessionId,
      eval_run_id: runId,
      eval_case_id: testCase.id,
      eval_variant: variant,
      eval_category: testCase.category,
      eval_dataset: testCase.dataset || "internal_mvp",
      eval_dataset_version: testCase.dataset_version || "legacy",
    };
  }

  try {
    const response = await fetch(joinUrl(baseUrl, apiPath), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "x-session-id": sessionId,
      },
      body: JSON.stringify(body),
    });

    const responseText = await response.text();
    const latencyMs = Date.now() - startedAt;
    const parsed = parseMaybeJson(responseText);

    if (!response.ok) {
      return {
        status: "provider_error",
        session_id: sessionId,
        model,
        response: null,
        error: {
          status: response.status,
          statusText: response.statusText,
          body: parsed,
        },
        latency_ms: latencyMs,
      };
    }

    const extractedResponse = extractResponseText(parsed).trim();
    if (extractedResponse.length === 0) {
      return {
        status: "invalid_output",
        session_id: sessionId,
        model,
        response: "",
        raw_response: parsed,
        usage: parsed?.usage,
        error: {
          message: "Provider returned HTTP 200 but no extractable response text.",
        },
        latency_ms: latencyMs,
      };
    }

    return {
      status: "success",
      session_id: sessionId,
      model,
      response: extractedResponse,
      raw_response: parsed,
      usage: parsed?.usage,
      latency_ms: latencyMs,
    };
  } catch (error) {
    return {
      status: "request_error",
      session_id: sessionId,
      model,
      response: null,
      error: {
        name: error?.name,
        message: error?.message || String(error),
      },
      latency_ms: Date.now() - startedAt,
    };
  }
}

async function callJudge({
  baseUrl,
  apiPath,
  apiKey,
  model,
  includeMetadata,
  tokenParam,
  maxTokens,
  promptTemplate,
  testCase,
  baseline,
  candidate,
  runId,
  sessionId,
  maxRetries = 0,
}) {
  if (baseline.status !== "success" || candidate.status !== "success") {
    return {
      status: "skipped_provider_error",
      session_id: sessionId,
      model,
      reason: "Baseline or candidate response failed before quality judging.",
    };
  }

  if (isInvalidOutput(baseline) || isInvalidOutput(candidate)) {
    return {
      status: "skipped_invalid_output",
      session_id: sessionId,
      model,
      reason: "Baseline or candidate response was empty before quality judging.",
    };
  }

  const startedAt = Date.now();
  const judgePrompt = renderJudgePrompt(promptTemplate, {
    prompt: testCase.prompt,
    expected_behavior: testCase.expected_behavior,
    baseline_response: baseline.response,
    candidate_response: candidate.response,
  });

  const body = {
    model,
    messages: [
      {
        role: "user",
        content: judgePrompt,
      },
    ],
    temperature: 0,
  };
  body[tokenParam] = maxTokens;

  if (includeMetadata) {
    body.metadata = {
      user_id: sessionId,
      eval_run_id: runId,
      eval_case_id: testCase.id,
      eval_variant: "judge",
      eval_category: testCase.category,
      eval_dataset: testCase.dataset || "internal_mvp",
      eval_dataset_version: testCase.dataset_version || "legacy",
    };
  }

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const isLastAttempt = attempt >= maxRetries;

    try {
      const response = await fetch(joinUrl(baseUrl, apiPath), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          "x-session-id": sessionId,
        },
        body: JSON.stringify(body),
      });

      const responseText = await response.text();
      const latencyMs = Date.now() - startedAt;
      const parsed = parseMaybeJson(responseText);

      if (!response.ok) {
        if (isRetryableJudgeStatus(response.status) && !isLastAttempt) {
          await sleep(retryDelayMs(attempt));
          continue;
        }

        return {
          status: "judge_provider_error",
          session_id: sessionId,
          model,
          result: null,
          error: {
            status: response.status,
            statusText: response.statusText,
            body: parsed,
            attempts: attempt + 1,
          },
          latency_ms: latencyMs,
        };
      }

      const judgeText = extractResponseText(parsed);
      const result = parseJudgeResult(judgeText);

      return {
        status: "success",
        session_id: sessionId,
        model,
        result,
        raw_response: parsed,
        usage: parsed?.usage,
        latency_ms: latencyMs,
      };
    } catch (error) {
      if (!isLastAttempt && isRetryableJudgeError(error)) {
        await sleep(retryDelayMs(attempt));
        continue;
      }

      return {
        status: "judge_request_error",
        session_id: sessionId,
        model,
        result: null,
        error: {
          name: error?.name,
          message: error?.message || String(error),
          attempts: attempt + 1,
        },
        latency_ms: Date.now() - startedAt,
      };
    }
  }

  return {
    status: "judge_request_error",
    session_id: sessionId,
    model,
    result: null,
    error: {
      message: "Judge request loop exited unexpectedly.",
      attempts: maxRetries + 1,
    },
    latency_ms: Date.now() - startedAt,
  };
}

function extractResponseText(payload) {
  const choiceMessage = payload?.choices?.[0]?.message?.content;
  if (typeof choiceMessage === "string") {
    return choiceMessage;
  }

  const content = payload?.content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (typeof part?.text === "string") return part.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }

  if (typeof payload?.output_text === "string") {
    return payload.output_text;
  }

  return JSON.stringify(payload);
}

function renderJudgePrompt(template, replacements) {
  return template.replace(/\{\{([a-z_]+)\}\}/g, (match, key) => {
    if (!Object.prototype.hasOwnProperty.call(replacements, key)) {
      return match;
    }
    return String(replacements[key] ?? "");
  });
}

function parseJudgeResult(text) {
  const jsonText = extractJsonObject(text);
  const result = JSON.parse(jsonText);
  validateJudgeResult(result);
  return result;
}

function extractJsonObject(text) {
  const trimmed = String(text || "").trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    return trimmed;
  }

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) {
    return extractJsonObject(fenced[1]);
  }

  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return trimmed.slice(start, end + 1);
  }

  throw new Error("Judge response did not contain a JSON object.");
}

function validateJudgeResult(result) {
  const requiredArrays = [
    "baseline_strengths",
    "candidate_strengths",
    "candidate_weaknesses",
  ];
  const winnerValues = new Set(["baseline", "candidate", "tie"]);

  for (const key of ["baseline_score", "candidate_score", "relative_score"]) {
    if (typeof result[key] !== "number" || Number.isNaN(result[key])) {
      throw new Error(`Judge result field ${key} must be a number.`);
    }
  }

  if (!winnerValues.has(result.winner)) {
    throw new Error("Judge result field winner must be baseline, candidate, or tie.");
  }

  if (typeof result.reason !== "string" || result.reason.length === 0) {
    throw new Error("Judge result field reason must be a non-empty string.");
  }

  for (const key of requiredArrays) {
    if (!Array.isArray(result[key])) {
      throw new Error(`Judge result field ${key} must be an array.`);
    }
  }
}

function isInvalidOutput(output) {
  return output?.status === "success" && !String(output.response || "").trim();
}

function isFatalJudgeFailure(judge) {
  if (judge?.status === "judge_request_error") {
    return true;
  }
  if (judge?.status !== "judge_provider_error") {
    return false;
  }

  const status = judge.error?.status;
  return status === 400 || status === 401 || status === 403 || status === 404 || status === 429;
}

function isRetryableJudgeStatus(status) {
  return status === 500 || status === 502 || status === 503 || status === 504;
}

function isRetryableJudgeError(error) {
  return error?.name === "TypeError" || error?.name === "AbortError";
}

function retryDelayMs(attempt) {
  return Math.min(1000 * 2 ** attempt, 4000);
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function readJsonl(filePath) {
  const text = await readFile(filePath, "utf8");
  return text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`Invalid JSONL at ${filePath}:${index + 1}: ${error.message}`);
      }
    });
}

async function readDatasets(datasetPaths) {
  const datasets = await Promise.all(
    datasetPaths.map(async (datasetPath) => {
      const rows = await readJsonl(datasetPath);
      return rows.map((row) => ({
        ...row,
        __dataset_path: datasetPath,
      }));
    })
  );
  return datasets.flat();
}

function validateUniqueCaseIds(cases) {
  const seen = new Map();
  const duplicates = [];
  for (const testCase of cases) {
    if (!testCase.id) continue;
    if (seen.has(testCase.id)) {
      duplicates.push(`${testCase.id} (${seen.get(testCase.id)}, ${testCase.__dataset_path})`);
    } else {
      seen.set(testCase.id, testCase.__dataset_path);
    }
  }
  if (duplicates.length > 0) {
    throw new Error(`Duplicate eval case ids across datasets: ${duplicates.join("; ")}`);
  }
}

function parseMaybeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function joinUrl(baseUrl, path) {
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

function getEnv(key, fallback) {
  const value = process.env[key];
  return value && value.trim().length > 0 ? value : fallback;
}

function getBooleanEnv(key, fallback) {
  const value = process.env[key];
  if (value === undefined || value.trim().length === 0) {
    return fallback;
  }
  return value.toLowerCase() === "true";
}

function getIntegerSetting(argValue, envKey, fallback) {
  const rawValue = argValue ?? process.env[envKey] ?? String(fallback);
  const value = Number(rawValue);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${envKey} must be a positive integer, got: ${rawValue}`);
  }
  return value;
}

function getNonNegativeIntegerSetting(argValue, envKey, fallback) {
  const rawValue = argValue ?? process.env[envKey] ?? String(fallback);
  const value = Number(rawValue);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${envKey} must be a non-negative integer, got: ${rawValue}`);
  }
  return value;
}

function getOptionalIntegerSetting(argValue, envKey, fallback) {
  const rawValue = argValue ?? process.env[envKey] ?? fallback;
  if (rawValue === null || rawValue === undefined || String(rawValue).trim() === "") {
    return null;
  }

  const normalized = String(rawValue).trim().toLowerCase();
  if (normalized === "none" || normalized === "off" || normalized === "provider_default") {
    return null;
  }

  const value = Number(rawValue);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(
      `${envKey} must be a positive integer, none, off, or provider_default; got: ${rawValue}`
    );
  }
  return value;
}

function getTokenParam(envKey, model, fallback) {
  const explicit = process.env[envKey];
  if (explicit && explicit.trim().length > 0) {
    return explicit.trim();
  }

  if (/^gpt-5/i.test(String(model || ""))) {
    return "max_completion_tokens";
  }

  return fallback;
}

function normalizeListArg(value) {
  if (value === undefined) {
    return [];
  }
  const values = Array.isArray(value) ? value : [value];
  return values
    .flatMap((item) => String(item).split(","))
    .map((item) => item.trim())
    .filter(Boolean);
}

function getCaseMetadata(testCase) {
  return {
    dataset: testCase.dataset || "internal_mvp",
    dataset_version: testCase.dataset_version || "legacy",
    source: testCase.source || "internal",
    license: testCase.license || "project-internal",
    difficulty: testCase.difficulty || "unspecified",
    risk: testCase.risk || inferRiskFromTags(testCase.tags),
    requires_repo_context: Boolean(testCase.requires_repo_context),
    requires_execution: Boolean(testCase.requires_execution),
    expected_stage: testCase.expected_stage || null,
    expected_tier: testCase.expected_tier || null,
    review_status: testCase.review_status || "draft",
  };
}

function inferRiskFromTags(tags = []) {
  if (tags.includes("high-risk")) return "high";
  if (tags.includes("medium-risk")) return "medium";
  if (tags.includes("low-risk")) return "low";
  return "unspecified";
}

function createRunId() {
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ].join("");
  return `eval_${stamp}`;
}

function validateEnv(keys) {
  const missing = keys.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required env vars: ${missing.join(", ")}`);
  }
}

function parseArgs(args) {
  const parsed = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      throw new Error(`Unexpected argument: ${arg}`);
    }

    const key = toCamelCase(arg.slice(2));
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${arg}`);
    }
    if (Object.prototype.hasOwnProperty.call(parsed, key)) {
      parsed[key] = Array.isArray(parsed[key])
        ? [...parsed[key], value]
        : [parsed[key], value];
    } else {
      parsed[key] = value;
    }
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
