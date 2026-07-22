#!/usr/bin/env tsx
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { analyzeTask, collectRequestText } from "../../packages/core/src/smart-routing/task-analyzer";
import { classifyTaskWithLlm } from "../../packages/core/src/smart-routing/llm-classifier";
import {
  SmartRouterConfig,
  SmartSessionState,
  SmartStage,
  TaskAnalysis,
  TaskClassifierResult,
} from "../../packages/core/src/smart-routing/types";

const DEFAULT_DATASET = "eval/datasets/coding_cases.jsonl";
const DEFAULT_OUTPUT_DIR = "eval/outputs/classifier_runs";
const DEFAULT_CONFIG = "~/.claude-code-router/config.json";

const CATEGORY_TO_STAGE: Record<string, SmartStage> = {
  planning: "plan",
  implementation: "implement",
  debug: "fix",
  test_generation: "test_generation",
  code_review: "review",
  refactor: "implement",
  explanation: "explain",
};

interface EvalCase {
  id: string;
  category: string;
  prompt: string;
  expected_stage?: SmartStage;
  dataset?: string;
  dataset_version?: string;
  source?: string;
  review_status?: string;
  tags?: string[];
  __dataset_path?: string;
}

interface ClassifierEvalRow {
  run_id: string;
  case_id: string;
  category: string;
  expected_stage: SmartStage | null;
  dataset: string;
  source: string;
  rules: {
    stage: SmartStage;
    confidence: number;
    ambiguous: boolean;
    runner_up_stage: SmartStage | null;
    score_margin: number | null;
    signals: string[];
  };
  classifier: TaskClassifierResult & {
    latency_ms: number;
    status: "success" | "error" | "dry_run";
  };
  final_stage: SmartStage;
  matched_expected: boolean | null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dryRun = args.dryRun === "true";
  const datasetPaths = normalizeListArg(args.dataset || DEFAULT_DATASET).map((path) =>
    resolve(path)
  );
  const categories = normalizeListArg(args.category);
  const maxCases = args.limit ? Number(args.limit) : undefined;
  const classifierModels = normalizeRepeatedArg(
    args.classifierModel || process.env.CLASSIFIER_MODEL
  );
  const timeoutMs = getOptionalIntegerArg(args.timeoutMs);
  const maxTokens = getOptionalIntegerArg(args.maxTokens);
  const maxPromptChars = getOptionalIntegerArg(args.maxPromptChars);
  const requestDelayMs = getOptionalIntegerArg(args.requestDelayMs) || 0;
  const maxRetries = getOptionalIntegerArg(args.maxRetries) ?? 2;
  const runId = args.runId || createRunId();
  const outputRoot = resolve(args.outputDir || DEFAULT_OUTPUT_DIR);
  const runDir = join(outputRoot, runId);
  const configPath = resolveHome(args.config || process.env.CLASSIFIER_EVAL_CONFIG || DEFAULT_CONFIG);

  if (!dryRun && classifierModels.length === 0) {
    throw new Error("Missing --classifier-model or CLASSIFIER_MODEL");
  }
  if (maxCases !== undefined && (!Number.isInteger(maxCases) || maxCases <= 0)) {
    throw new Error(`--limit must be a positive integer, got: ${args.limit}`);
  }

  const rawConfig = await readJson(configPath);
  const baseSmartConfig = buildSmartRouterConfig(rawConfig);
  const cases = await readDatasets(datasetPaths);
  validateUniqueCaseIds(cases);
  const filteredCases =
    categories.length > 0 ? cases.filter((testCase) => categories.includes(testCase.category)) : cases;
  if (filteredCases.length === 0) {
    throw new Error(`No eval cases matched categories: ${categories.join(", ")}`);
  }
  const selectedCases = maxCases ? filteredCases.slice(0, maxCases) : filteredCases;
  const selectedModels = dryRun && classifierModels.length === 0
    ? ["dry-run-classifier"]
    : classifierModels;

  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "run_config.json"),
    `${JSON.stringify(
      {
        run_id: runId,
        datasets: datasetPaths,
        categories: categories.length > 0 ? categories : null,
        case_count: selectedCases.length,
        classifier_models: selectedModels,
        config: configPath,
        dry_run: dryRun,
        request_delay_ms: requestDelayMs,
        max_retries: maxRetries,
        created_at: new Date().toISOString(),
      },
      null,
      2
    )}\n`
  );

  const rowsPath = join(runDir, "classifier_results.jsonl");
  const rowsStream = createWriteStream(rowsPath, { flags: "w" });
  const rows: ClassifierEvalRow[] = [];

  for (const classifierModel of selectedModels) {
    console.log(`Classifier: ${classifierModel}`);
    const config = {
      ...baseSmartConfig,
      analyzer: {
        ...(baseSmartConfig.analyzer || {}),
        classifierModel,
        onlyWhenAmbiguous: false,
        ...(timeoutMs ? { timeoutMs } : {}),
        ...(maxTokens ? { maxTokens } : {}),
        ...(maxPromptChars ? { maxPromptChars } : {}),
      },
    };

    for (let index = 0; index < selectedCases.length; index += 1) {
      const testCase = selectedCases[index];
      console.log(`[${index + 1}/${selectedCases.length}] ${testCase.id} (${testCase.category})`);
      const row = await runClassifierCase({
        runId,
        testCase,
        classifierModel,
        config,
        dryRun,
        maxRetries,
      });
      rows.push(row);
      rowsStream.write(`${JSON.stringify(row)}\n`);
      if (!dryRun && requestDelayMs > 0) {
        await sleep(requestDelayMs);
      }
    }
  }

  await new Promise<void>((resolveStream) => rowsStream.end(resolveStream));
  const summary = buildSummary({
    runId,
    rows,
    caseCount: selectedCases.length,
    classifierModels: selectedModels,
  });
  await writeFile(join(runDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  await writeFile(join(runDir, "summary.md"), renderSummary(summary));

  console.log(`Classifier rows written to ${rowsPath}`);
  console.log(`Summary JSON written to ${join(runDir, "summary.json")}`);
  console.log(`Summary Markdown written to ${join(runDir, "summary.md")}`);
}

async function runClassifierCase(options: {
  runId: string;
  testCase: EvalCase;
  classifierModel: string;
  config: SmartRouterConfig;
  dryRun: boolean;
  maxRetries: number;
}): Promise<ClassifierEvalRow> {
  const req = {
    body: {
      messages: [{ role: "user", content: options.testCase.prompt }],
    },
  };
  const session = createSession(`${options.runId}_${options.testCase.id}_${options.classifierModel}`);
  const rulesAnalysis = analyzeTask(req, session);
  const expectedStage = expectedStageForCase(options.testCase);
  const startedAt = Date.now();
  const classifier = options.dryRun
    ? {
        model: options.classifierModel,
        stage: rulesAnalysis.stage,
        confidence: rulesAnalysis.confidence,
        signals: ["dry_run_rules"],
        reason: "Dry run uses rules analysis instead of calling a classifier provider.",
        latency_ms: 0,
        status: "dry_run" as const,
      }
    : await callClassifier({
        req,
        session,
        config: options.config,
        rulesAnalysis,
        classifierModel: options.classifierModel,
        maxRetries: options.maxRetries,
        startedAt,
      });

  const finalStage = classifier.stage || rulesAnalysis.stage;
  return {
    run_id: options.runId,
    case_id: options.testCase.id,
    category: options.testCase.category,
    expected_stage: expectedStage,
    dataset: options.testCase.dataset || "internal_mvp",
    source: options.testCase.source || "internal",
    rules: {
      stage: rulesAnalysis.stage,
      confidence: rulesAnalysis.confidence,
      ambiguous: Boolean(rulesAnalysis.ambiguous),
      runner_up_stage: rulesAnalysis.runnerUpStage || null,
      score_margin: rulesAnalysis.scoreMargin ?? null,
      signals: rulesAnalysis.signals,
    },
    classifier,
    final_stage: finalStage,
    matched_expected: expectedStage ? finalStage === expectedStage : null,
  };
}

async function callClassifier(options: {
  req: any;
  session: SmartSessionState;
  config: SmartRouterConfig;
  rulesAnalysis: TaskAnalysis;
  classifierModel: string;
  maxRetries: number;
  startedAt: number;
}): Promise<ClassifierEvalRow["classifier"]> {
  let lastError = "";
  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    try {
      const result = await classifyTaskWithLlm({
        req: options.req,
        session: options.session,
        config: options.config,
        rulesAnalysis: options.rulesAnalysis,
        requestText: collectRequestText(options.req),
      });
      const status = result.error ? "error" : "success";
      if (status === "success" || !isRetryableClassifierError(result.error) || attempt >= options.maxRetries) {
        return {
          model: result.model || options.classifierModel,
          ...result,
          signals: [
            ...(result.signals || []),
            ...(attempt > 0 ? [`classifier_retry_attempts:${attempt}`] : []),
          ],
          latency_ms: Date.now() - options.startedAt,
          status,
        };
      }
      lastError = result.error || "";
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (!isRetryableClassifierError(lastError) || attempt >= options.maxRetries) {
        return {
          model: options.classifierModel,
          error: lastError,
          signals: attempt > 0 ? [`classifier_retry_attempts:${attempt}`] : [],
          latency_ms: Date.now() - options.startedAt,
          status: "error",
        };
      }
    }

    await sleep(retryDelayMs(attempt));
  }

  return {
    model: options.classifierModel,
    error: lastError,
    latency_ms: Date.now() - options.startedAt,
    status: "error",
  };
}

function buildSummary(options: {
  runId: string;
  rows: ClassifierEvalRow[];
  caseCount: number;
  classifierModels: string[];
}) {
  const byModel = options.classifierModels.map((model) => {
    const modelRows = options.rows.filter((row) => row.classifier.model === model);
    const successfulRows = modelRows.filter((row) => row.classifier.status !== "error");
    return {
      model,
      case_count: modelRows.length,
      success_count: successfulRows.length,
      error_count: modelRows.filter((row) => row.classifier.status === "error").length,
      stage_match_rate: rate(
        modelRows.filter((row) => row.expected_stage),
        (row) => row.matched_expected === true
      ),
      low_confidence_rate: rate(successfulRows, (row) => (row.classifier.confidence ?? 0) < 0.75),
      avg_latency_ms: average(successfulRows.map((row) => row.classifier.latency_ms)),
      stage_distribution: countValues(modelRows.map((row) => row.final_stage)),
      category_breakdown: buildCategoryBreakdown(modelRows),
    };
  });

  return {
    run_id: options.runId,
    case_count: options.caseCount,
    classifier_models: options.classifierModels,
    models: byModel,
    created_at: new Date().toISOString(),
  };
}

function buildCategoryBreakdown(rows: ClassifierEvalRow[]) {
  const categories = [...new Set(rows.map((row) => row.category))].sort();
  return categories.map((category) => {
    const scopedRows = rows.filter((row) => row.category === category);
    const expectedRows = scopedRows.filter((row) => row.expected_stage);
    const successfulRows = scopedRows.filter((row) => row.classifier.status !== "error");
    return {
      category,
      case_count: scopedRows.length,
      success_count: successfulRows.length,
      stage_match_rate: rate(expectedRows, (row) => row.matched_expected === true),
      low_confidence_rate: rate(successfulRows, (row) => (row.classifier.confidence ?? 0) < 0.75),
      avg_latency_ms: average(successfulRows.map((row) => row.classifier.latency_ms)),
      stage_distribution: countValues(scopedRows.map((row) => row.final_stage)),
    };
  });
}

function renderSummary(summary: ReturnType<typeof buildSummary>): string {
  const lines: string[] = [];
  lines.push(`# Classifier Eval Summary: ${summary.run_id}`);
  lines.push("");
  lines.push(`- Cases per model: ${summary.case_count}`);
  lines.push(`- Classifier models: ${summary.classifier_models.join(", ")}`);
  lines.push("");
  lines.push("## Model Summary");
  lines.push("");
  lines.push("| Model | Cases | Success | Errors | Stage Match | Low Confidence | Avg Latency | Stage Mix |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---|");
  for (const model of summary.models) {
    lines.push(
      `| ${model.model} | ${model.case_count} | ${model.success_count} | ${model.error_count} | ${formatPercent(model.stage_match_rate)} | ${formatPercent(model.low_confidence_rate)} | ${formatNumber(model.avg_latency_ms)} | ${formatCounts(model.stage_distribution)} |`
    );
  }
  lines.push("");
  lines.push("## Category Breakdown");
  for (const model of summary.models) {
    lines.push("");
    lines.push(`### ${model.model}`);
    lines.push("");
    lines.push("| Category | Cases | Success | Stage Match | Low Confidence | Avg Latency | Stage Mix |");
    lines.push("|---|---:|---:|---:|---:|---:|---|");
    for (const category of model.category_breakdown) {
      lines.push(
        `| ${category.category} | ${category.case_count} | ${category.success_count} | ${formatPercent(category.stage_match_rate)} | ${formatPercent(category.low_confidence_rate)} | ${formatNumber(category.avg_latency_ms)} | ${formatCounts(category.stage_distribution)} |`
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

async function readDatasets(datasetPaths: string[]): Promise<EvalCase[]> {
  const datasets = await Promise.all(
    datasetPaths.map(async (datasetPath) => {
      const rows = await readJsonl(datasetPath);
      return rows.map((row) => ({ ...row, __dataset_path: datasetPath }));
    })
  );
  return datasets.flat() as EvalCase[];
}

async function readJsonl(filePath: string): Promise<unknown[]> {
  const text = await readFile(filePath, "utf8");
  return text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`Invalid JSONL at ${filePath}:${index + 1}: ${(error as Error).message}`);
      }
    });
}

async function readJson(filePath: string): Promise<any> {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    throw new Error(`Failed to read JSON config at ${filePath}: ${(error as Error).message}`);
  }
}

function buildSmartRouterConfig(rawConfig: any): SmartRouterConfig {
  const smartRouter = rawConfig.SmartRouter || rawConfig.smartRouter || {};
  return {
    ...smartRouter,
    providers: rawConfig.Providers || rawConfig.providers || [],
  } as SmartRouterConfig;
}

function createSession(sessionId: string): SmartSessionState {
  const now = Date.now();
  return {
    sessionId,
    stage: "intent",
    risk: "low",
    attemptCount: 0,
    sameErrorCount: 0,
    lastSignals: [],
    riskReasons: [],
    modelsUsed: [],
    stageCounts: {},
    turnCount: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function expectedStageForCase(testCase: EvalCase): SmartStage | null {
  if (testCase.expected_stage) return testCase.expected_stage;
  return CATEGORY_TO_STAGE[testCase.category] || null;
}

function validateUniqueCaseIds(cases: EvalCase[]) {
  const seen = new Map<string, string>();
  const duplicates: string[] = [];
  for (const testCase of cases) {
    if (!testCase.id) continue;
    if (seen.has(testCase.id)) {
      duplicates.push(`${testCase.id} (${seen.get(testCase.id)}, ${testCase.__dataset_path})`);
    } else {
      seen.set(testCase.id, testCase.__dataset_path || "");
    }
  }
  if (duplicates.length > 0) {
    throw new Error(`Duplicate eval case ids across datasets: ${duplicates.join("; ")}`);
  }
}

function countValues(values: Array<string | null | undefined>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) {
    const key = value || "missing";
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

function rate<T>(rows: T[], predicate: (row: T) => boolean): number | null {
  if (rows.length === 0) return null;
  return rows.filter(predicate).length / rows.length;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function formatCounts(counts: Record<string, number>): string {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, value]) => `${key}=${value}`)
    .join("<br>");
}

function formatPercent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(2)}%`;
}

function formatNumber(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "n/a";
  return Number(value.toFixed(2)).toString();
}

function normalizeListArg(value: unknown): string[] {
  if (value === undefined) {
    return [];
  }
  const values = Array.isArray(value) ? value : [value];
  return values
    .flatMap((item) => String(item).split(","))
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeRepeatedArg(value: unknown): string[] {
  if (value === undefined) {
    return [];
  }
  const values = Array.isArray(value) ? value : [value];
  return values.map((item) => String(item).trim()).filter(Boolean);
}

function getOptionalIntegerArg(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(Array.isArray(value) ? value[value.length - 1] : value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Expected positive integer, got: ${String(value)}`);
  }
  return parsed;
}

function isRetryableClassifierError(error: unknown): boolean {
  const message = String(error || "");
  return (
    message.includes("classifier_provider_error:429") ||
    message.includes("classifier_provider_error:500") ||
    message.includes("classifier_provider_error:502") ||
    message.includes("classifier_provider_error:503") ||
    message.includes("classifier_provider_error:504") ||
    message.includes("This operation was aborted") ||
    message.includes("fetch failed")
  );
}

function retryDelayMs(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 5000);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function resolveHome(path: string): string {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(path);
}

function createRunId(): string {
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ].join("");
  return `classifier_eval_${stamp}`;
}

function parseArgs(args: string[]): Record<string, string | string[]> {
  const parsed: Record<string, string | string[]> = {};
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
        : [parsed[key] as string, value];
    } else {
      parsed[key] = value;
    }
    index += 1;
  }
  return parsed;
}

function toCamelCase(value: string): string {
  return value.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
