#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const DEFAULT_RUNS_DIR = "eval/outputs/runs";
const DEFAULT_OUTPUT_DIR = "eval/outputs/combined";

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const runIds = normalizeListArg(args.runId || args.runs);
  if (runIds.length === 0) {
    throw new Error("Provide at least one --run-id value.");
  }

  const runsDir = resolve(args.runsDir || DEFAULT_RUNS_DIR);
  const outputRoot = resolve(args.outputDir || DEFAULT_OUTPUT_DIR);
  const combinedId = args.combinedId || createCombinedId();
  const outputDir = join(outputRoot, combinedId);

  const summaries = await Promise.all(
    runIds.map(async (runId) => {
      const summaryPath = join(runsDir, runId, "summary.json");
      const rawOutputsPath = join(runsDir, runId, "raw_outputs.jsonl");
      const summary = JSON.parse(await readFile(summaryPath, "utf8"));
      const raw_rows = await readJsonl(rawOutputsPath);
      return {
        run_id: runId,
        summary_path: summaryPath,
        raw_outputs_path: rawOutputsPath,
        summary,
        raw_rows,
      };
    })
  );

  const combined = buildCombinedSummary(combinedId, summaries);
  await mkdir(outputDir, { recursive: true });

  const jsonPath = join(outputDir, "summary.json");
  const mdPath = join(outputDir, "summary.md");
  await writeFile(jsonPath, `${JSON.stringify(combined, null, 2)}\n`, "utf8");
  await writeFile(mdPath, renderMarkdown(combined), "utf8");

  console.log(`Combined summary JSON written to ${jsonPath}`);
  console.log(`Combined summary Markdown written to ${mdPath}`);
}

function buildCombinedSummary(combinedId, summaries) {
  const caseRows = summaries.flatMap(({ run_id, summary }) =>
    (summary.case_quality || []).map((row) => ({
      ...row,
      run_id,
    }))
  );
  const unjudgedCases = summaries.flatMap(({ run_id, summary }) =>
    (summary.unjudged_cases || []).map((row) => ({
      ...row,
      run_id,
    }))
  );
  const caseCount = sum(summaries.map(({ summary }) => summary.case_count || 0));
  const judgedCount = caseRows.length;

  return {
    combined_id: combinedId,
    generated_at: new Date().toISOString(),
    run_ids: summaries.map(({ run_id }) => run_id),
    case_count: caseCount,
    judged_count: judgedCount,
    eval_settings: buildCombinedEvalSettings(summaries),
    quality: buildQuality(caseRows),
    reliability: buildReliability(summaries),
    runs: summaries.map(({ run_id, summary, summary_path }) => ({
      run_id,
      summary_path,
      case_count: summary.case_count,
      judged_count: summary.judged_count,
      baseline_avg: summary.quality?.baseline_avg ?? null,
      candidate_avg: summary.quality?.candidate_avg ?? null,
      quality_ratio_on_success: summary.quality?.quality_ratio_on_success ?? null,
      candidate_win_rate: summary.quality?.candidate_win_rate ?? null,
      candidate_strict_win_rate: summary.quality?.candidate_strict_win_rate ?? null,
      near_tie_rate: summary.quality?.near_tie_rate ?? null,
      both_outputs_success_rate: summary.reliability?.both_outputs_success_rate ?? null,
      baseline_provider_error_rate:
        summary.reliability?.baseline_provider_error_rate ?? null,
      candidate_provider_error_rate:
        summary.reliability?.candidate_provider_error_rate ?? null,
      judge_error_rate: summary.reliability?.judge_error_rate ?? null,
      weak_categories: summary.weak_categories || [],
      unjudged_count: (summary.unjudged_cases || []).length,
    })),
    categories: buildDimensionSummaries("category", caseRows, summaries),
    category_usage: buildCategoryUsage(summaries),
    datasets: buildMetadataDimensionSummaries("dataset", caseRows, summaries),
    review_statuses: buildMetadataDimensionSummaries(
      "review_status",
      caseRows,
      summaries
    ),
    risks: buildMetadataDimensionSummaries("risk", caseRows, summaries),
    audit: buildAudit(summaries),
    status_counts: {
      baseline: sumStatusCounts(summaries, "baseline"),
      candidate: sumStatusCounts(summaries, "candidate"),
      judge: sumStatusCounts(summaries, "judge"),
    },
    unjudged_cases: unjudgedCases,
    suspicious_categories: buildSuspiciousCategories(caseRows),
  };
}

function buildCategoryUsage(summaries) {
  const statsByCategory = new Map();
  for (const { raw_rows } of summaries) {
    for (const row of raw_rows) {
      const category = row.category || "missing";
      const stats = getOrCreateUsageStats(statsByCategory, category);
      addVariantUsage(stats.baseline, row.baseline, row.baseline?.model);
      const candidateModel = getCandidateModel(row);
      addVariantUsage(stats.candidate, row.candidate, candidateModel);
      const modelStats = getOrCreateModelUsageStats(
        stats.candidate_by_model,
        normalizeModelName(candidateModel)
      );
      addVariantUsage(modelStats.candidate, row.candidate, candidateModel);
      addVariantUsage(modelStats.baseline, row.baseline, row.baseline?.model);
    }
  }

  return Array.from(statsByCategory.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([category, stats]) => ({
      category,
      baseline: finalizeUsageStats(stats.baseline),
      candidate: finalizeUsageStats(stats.candidate),
      candidate_by_model: Array.from(stats.candidate_by_model.entries())
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([model, modelStats]) => ({
          model,
          baseline: finalizeUsageStats(modelStats.baseline),
          candidate: finalizeUsageStats(modelStats.candidate),
        })),
    }));
}

function getOrCreateUsageStats(statsByCategory, category) {
  if (!statsByCategory.has(category)) {
    statsByCategory.set(category, {
      baseline: createUsageStats(),
      candidate: createUsageStats(),
      candidate_by_model: new Map(),
    });
  }
  return statsByCategory.get(category);
}

function getOrCreateModelUsageStats(statsByModel, model) {
  if (!statsByModel.has(model)) {
    statsByModel.set(model, {
      baseline: createUsageStats(),
      candidate: createUsageStats(),
    });
  }
  return statsByModel.get(model);
}

function createUsageStats() {
  return {
    calls: 0,
    success_calls: 0,
    error_calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    model_distribution: {},
  };
}

function addVariantUsage(stats, output, model) {
  stats.calls += 1;
  if (output?.status === "success") {
    stats.success_calls += 1;
  } else {
    stats.error_calls += 1;
  }

  const modelName = normalizeModelName(model || output?.raw_response?.model || output?.model);
  stats.model_distribution[modelName] = (stats.model_distribution[modelName] || 0) + 1;

  const usage = normalizeUsage(output?.usage || output?.raw_response?.usage);
  stats.input_tokens += usage.input_tokens;
  stats.output_tokens += usage.output_tokens;
  stats.total_tokens += usage.total_tokens;
  stats.cache_read_tokens += usage.cache_read_tokens;
  stats.cache_write_tokens += usage.cache_write_tokens;
}

function finalizeUsageStats(stats) {
  return {
    calls: stats.calls,
    success_calls: stats.success_calls,
    error_calls: stats.error_calls,
    input_tokens: stats.input_tokens,
    output_tokens: stats.output_tokens,
    total_tokens: stats.total_tokens,
    cache_read_tokens: stats.cache_read_tokens,
    cache_write_tokens: stats.cache_write_tokens,
    avg_input_tokens_per_success: averagePerSuccess(
      stats.input_tokens,
      stats.success_calls
    ),
    avg_output_tokens_per_success: averagePerSuccess(
      stats.output_tokens,
      stats.success_calls
    ),
    model_distribution: stats.model_distribution,
  };
}

function normalizeUsage(usage = {}) {
  const inputTokens = firstPositiveNumber(usage.input_tokens, usage.prompt_tokens);
  const outputTokens = firstPositiveNumber(
    usage.output_tokens,
    usage.completion_tokens
  );
  const totalTokens = numberValue(
    usage.total_tokens ||
      (inputTokens || outputTokens ? inputTokens + outputTokens : undefined)
  );
  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: totalTokens,
    cache_read_tokens: numberValue(
      usage.cache_read_input_tokens ?? usage.prompt_tokens_details?.cached_tokens
    ),
    cache_write_tokens: numberValue(
      numberValue(usage.claude_cache_creation_5_m_tokens) +
        numberValue(usage.claude_cache_creation_1_h_tokens) +
        numberValue(usage.prompt_tokens_details?.cached_creation_tokens)
    ),
  };
}

function getCandidateModel(row) {
  return (
    row.candidate?.raw_response?.model ||
    row.candidate?.model ||
    row.candidate?.raw_response?.usage?.model ||
    "missing"
  );
}

function normalizeModelName(model) {
  if (Array.isArray(model)) return model.join(",");
  return String(model || "missing");
}

function averagePerSuccess(value, successCalls) {
  if (!successCalls) return null;
  return round(value / successCalls);
}

function buildCombinedEvalSettings(summaries) {
  return {
    response_max_tokens: uniqueValues(
      summaries.map(({ summary }) =>
        summary.eval_settings?.response_max_tokens === null ||
        summary.eval_settings?.response_max_tokens === undefined
          ? "provider_default"
          : summary.eval_settings.response_max_tokens
      )
    ),
    judge_max_tokens: uniqueValues(
      summaries.map(({ summary }) => summary.eval_settings?.judge_max_tokens ?? null)
    ),
    baseline_models: uniqueValues(
      summaries.map(({ summary }) => summary.eval_settings?.baseline_model ?? null)
    ),
    candidate_models: uniqueValues(
      summaries.map(({ summary }) => summary.eval_settings?.candidate_model ?? null)
    ),
    judge_models: uniqueValues(
      summaries.map(({ summary }) => summary.eval_settings?.judge_model ?? null)
    ),
    caveat:
      "This combined report merges separately executed runs. Scores are directional; provider defaults, transient provider errors, and repeated stochastic model calls can make category runs differ from a single full run.",
  };
}

function buildQuality(rows) {
  const baselineAvg = average(rows.map((row) => row.baseline_score));
  const candidateAvg = average(rows.map((row) => row.candidate_score));
  return {
    baseline_avg: baselineAvg,
    candidate_avg: candidateAvg,
    quality_ratio_on_success:
      baselineAvg && baselineAvg > 0 ? round(candidateAvg / baselineAvg) : null,
    candidate_win_rate: rate(
      rows,
      (row) => row.candidate_score >= row.baseline_score
    ),
    candidate_strict_win_rate: rate(
      rows,
      (row) => row.candidate_score > row.baseline_score
    ),
    near_tie_rate: rate(
      rows,
      (row) => row.candidate_score >= row.baseline_score * 0.9
    ),
    baseline_wins: rows.filter((row) => row.winner === "baseline").length,
    candidate_wins: rows.filter((row) => row.winner === "candidate").length,
    ties: rows.filter((row) => row.winner === "tie").length,
  };
}

function buildReliability(summaries) {
  const caseCount = sum(summaries.map(({ summary }) => summary.case_count || 0));
  return {
    both_outputs_success_rate: weightedRate(
      summaries,
      "both_outputs_success_rate",
      caseCount
    ),
    baseline_provider_error_rate: weightedRate(
      summaries,
      "baseline_provider_error_rate",
      caseCount
    ),
    candidate_provider_error_rate: weightedRate(
      summaries,
      "candidate_provider_error_rate",
      caseCount
    ),
    baseline_invalid_output_rate: weightedRate(
      summaries,
      "baseline_invalid_output_rate",
      caseCount
    ),
    candidate_invalid_output_rate: weightedRate(
      summaries,
      "candidate_invalid_output_rate",
      caseCount
    ),
    judge_error_rate: weightedRate(summaries, "judge_error_rate", caseCount),
  };
}

function buildDimensionSummaries(field, rows, summaries) {
  const caseCounts = new Map();
  for (const { summary } of summaries) {
    for (const category of summary.categories || []) {
      if (field !== "category") continue;
      caseCounts.set(
        category.category,
        (caseCounts.get(category.category) || 0) + (category.case_count || 0)
      );
    }
  }

  const values = uniqueValues([
    ...rows.map((row) => row[field] || "missing"),
    ...caseCounts.keys(),
  ]);

  return values.map((value) => {
    const scopedRows = rows.filter((row) => (row[field] || "missing") === value);
    const quality = buildQuality(scopedRows);
    const categorySummaries =
      field === "category"
        ? summaries.flatMap(({ summary }) =>
            (summary.categories || []).filter((category) => category.category === value)
          )
        : [];

    return {
      [field]: value,
      case_count: caseCounts.get(value) || scopedRows.length,
      judged_count: scopedRows.length,
      ...quality,
      selected_model_distribution: sumDistributions(
        categorySummaries.map((category) => category.selected_model_distribution)
      ),
      smart_tier_distribution: sumDistributions(
        categorySummaries.map((category) => category.smart_tier_distribution)
      ),
      smart_stage_distribution: sumDistributions(
        categorySummaries.map((category) => category.smart_stage_distribution)
      ),
      smart_analyzer_distribution: sumDistributions(
        categorySummaries.map((category) => category.smart_analyzer_distribution)
      ),
      classifier_model_distribution: sumDistributions(
        categorySummaries.map((category) => category.classifier_model_distribution)
      ),
      classifier_override_distribution: sumDistributions(
        categorySummaries.map((category) => category.classifier_override_distribution)
      ),
    };
  });
}

function buildMetadataDimensionSummaries(field, rows, summaries) {
  const caseCounts = new Map();
  for (const { summary } of summaries) {
    const key = `${field}s`;
    for (const item of summary[key] || []) {
      const value = item[field] || "missing";
      caseCounts.set(value, (caseCounts.get(value) || 0) + (item.case_count || 0));
    }
  }

  const values = uniqueValues([
    ...rows.map((row) => row.case_metadata?.[field] || "missing"),
    ...caseCounts.keys(),
  ]);

  return values.map((value) => {
    const scopedRows = rows.filter(
      (row) => (row.case_metadata?.[field] || "missing") === value
    );
    return {
      [field]: value,
      case_count: caseCounts.get(value) || scopedRows.length,
      judged_count: scopedRows.length,
      ...buildQuality(scopedRows),
    };
  });
}

function buildAudit(summaries) {
  const auditSummaries = summaries.map(({ summary }) => summary.audit || {});
  return {
    audit_matched_count: sum(
      auditSummaries.map((audit) => audit.audit_matched_count || 0)
    ),
    audit_case_count: sum(auditSummaries.map((audit) => audit.audit_case_count || 0)),
    candidate_audit_matched_count: sum(
      auditSummaries.map((audit) => audit.candidate_audit_matched_count || 0)
    ),
    candidate_success_count: sum(
      auditSummaries.map((audit) => audit.candidate_success_count || 0)
    ),
    selected_model_distribution: sumDistributions(
      auditSummaries.map((audit) => audit.selected_model_distribution)
    ),
    provider_model_distribution: sumDistributions(
      auditSummaries.map((audit) => audit.provider_model_distribution)
    ),
    smart_stage_distribution: sumDistributions(
      auditSummaries.map((audit) => audit.smart_stage_distribution)
    ),
    smart_analyzer_distribution: sumDistributions(
      auditSummaries.map((audit) => audit.smart_analyzer_distribution)
    ),
    classifier_model_distribution: sumDistributions(
      auditSummaries.map((audit) => audit.classifier_model_distribution)
    ),
    classifier_override_distribution: sumDistributions(
      auditSummaries.map((audit) => audit.classifier_override_distribution)
    ),
    smart_risk_distribution: sumDistributions(
      auditSummaries.map((audit) => audit.smart_risk_distribution)
    ),
    smart_tier_distribution: sumDistributions(
      auditSummaries.map((audit) => audit.smart_tier_distribution)
    ),
  };
}

function buildSuspiciousCategories(rows) {
  return buildDimensionSummaries("category", rows, [])
    .filter(
      (category) =>
        category.judged_count > 0 &&
        (category.baseline_avg < 5 || category.quality_ratio_on_success > 1.5)
    )
    .map((category) => ({
      category: category.category,
      judged_count: category.judged_count,
      baseline_avg: category.baseline_avg,
      candidate_avg: category.candidate_avg,
      quality_ratio_on_success: category.quality_ratio_on_success,
      reason:
        category.baseline_avg < 5
          ? "low_baseline_average"
          : "large_candidate_advantage",
    }));
}

function renderMarkdown(summary) {
  const lines = [];
  lines.push(`# Combined Eval Summary: ${summary.combined_id}`);
  lines.push("");
  lines.push("## Overall");
  lines.push("");
  lines.push(`- Runs: ${summary.run_ids.length}`);
  lines.push(`- Cases: ${summary.case_count}`);
  lines.push(`- Judged cases: ${summary.judged_count}`);
  lines.push(`- Quality ratio on success: ${formatNumber(summary.quality.quality_ratio_on_success)}`);
  lines.push(`- Baseline avg score: ${formatNumber(summary.quality.baseline_avg)}`);
  lines.push(`- Candidate avg score: ${formatNumber(summary.quality.candidate_avg)}`);
  lines.push(`- Candidate non-loss rate: ${formatPercent(summary.quality.candidate_win_rate)}`);
  lines.push(`- Candidate strict win rate: ${formatPercent(summary.quality.candidate_strict_win_rate)}`);
  lines.push(`- Near-tie rate: ${formatPercent(summary.quality.near_tie_rate)}`);
  lines.push(`- Baseline wins: ${summary.quality.baseline_wins}`);
  lines.push(`- Candidate wins: ${summary.quality.candidate_wins}`);
  lines.push(`- Ties: ${summary.quality.ties}`);
  lines.push("");
  lines.push("## Eval Settings");
  lines.push("");
  lines.push(
    `- Response max tokens: ${formatListValue(summary.eval_settings.response_max_tokens)}`
  );
  lines.push(`- Judge max tokens: ${formatListValue(summary.eval_settings.judge_max_tokens)}`);
  lines.push(`- Baseline models: ${formatListValue(summary.eval_settings.baseline_models)}`);
  lines.push(`- Candidate models: ${formatListValue(summary.eval_settings.candidate_models)}`);
  lines.push(`- Judge models: ${formatListValue(summary.eval_settings.judge_models)}`);
  lines.push(`- Caveat: ${summary.eval_settings.caveat}`);
  lines.push("");
  lines.push("## Reliability");
  lines.push("");
  lines.push(`- Both outputs success rate: ${formatPercent(summary.reliability.both_outputs_success_rate)}`);
  lines.push(`- Baseline provider error rate: ${formatPercent(summary.reliability.baseline_provider_error_rate)}`);
  lines.push(`- Candidate provider error rate: ${formatPercent(summary.reliability.candidate_provider_error_rate)}`);
  lines.push(`- Baseline invalid output rate: ${formatPercent(summary.reliability.baseline_invalid_output_rate)}`);
  lines.push(`- Candidate invalid output rate: ${formatPercent(summary.reliability.candidate_invalid_output_rate)}`);
  lines.push(`- Judge error rate: ${formatPercent(summary.reliability.judge_error_rate)}`);
  lines.push("");
  lines.push("## Run Breakdown");
  lines.push("");
  lines.push(
    "| Run | Cases | Judged | Baseline Avg | Candidate Avg | Ratio | Non-loss | Candidate Errors | Unjudged |"
  );
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const run of summary.runs) {
    lines.push(
      `| ${run.run_id} | ${run.case_count} | ${run.judged_count} | ${formatNumber(run.baseline_avg)} | ${formatNumber(run.candidate_avg)} | ${formatNumber(run.quality_ratio_on_success)} | ${formatPercent(run.candidate_win_rate)} | ${formatPercent(run.candidate_provider_error_rate)} | ${run.unjudged_count} |`
    );
  }
  lines.push("");
  lines.push("## Category Breakdown");
  lines.push("");
  lines.push(
    "| Category | Cases | Judged | Baseline Avg | Candidate Avg | Ratio | Non-loss | Strict Win | Near Tie | Model Mix | Tier Mix | Stage Mix |"
  );
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|");
  for (const category of summary.categories.sort((a, b) =>
    String(a.category).localeCompare(String(b.category))
  )) {
    lines.push(
      `| ${category.category} | ${category.case_count} | ${category.judged_count} | ${formatNumber(category.baseline_avg)} | ${formatNumber(category.candidate_avg)} | ${formatNumber(category.quality_ratio_on_success)} | ${formatPercent(category.candidate_win_rate)} | ${formatPercent(category.candidate_strict_win_rate)} | ${formatPercent(category.near_tie_rate)} | ${formatDistribution(category.selected_model_distribution)} | ${formatDistribution(category.smart_tier_distribution)} | ${formatDistribution(category.smart_stage_distribution)} |`
    );
  }
  lines.push("");
  lines.push("## Usage Attribution By Category");
  lines.push("");
  lines.push(
    "| Category | Baseline Calls | Baseline Input | Baseline Output | Baseline Cache Read | Candidate Calls | Candidate Input | Candidate Output | Candidate Cache Read | Candidate Models |"
  );
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---|");
  for (const item of summary.category_usage) {
    lines.push(
      `| ${item.category} | ${item.baseline.calls} | ${item.baseline.input_tokens} | ${item.baseline.output_tokens} | ${item.baseline.cache_read_tokens} | ${item.candidate.calls} | ${item.candidate.input_tokens} | ${item.candidate.output_tokens} | ${item.candidate.cache_read_tokens} | ${formatDistribution(item.candidate.model_distribution)} |`
    );
  }
  lines.push("");
  lines.push(
    "Usage attribution is based on provider-returned usage fields when present. It is token/call attribution only, not billing-authoritative cost attribution."
  );
  lines.push("");
  lines.push("## Usage Attribution By Category And Candidate Model");
  lines.push("");
  lines.push(
    "| Category | Baseline Calls | Baseline Input | Baseline Output | Baseline Cache Read | Baseline Avg Output / Success | Candidate Model | Candidate Calls | Success | Errors | Candidate Input | Candidate Output | Candidate Cache Read | Candidate Cache Write | Candidate Avg Output / Success |"
  );
  lines.push("|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const item of summary.category_usage) {
    for (const modelStats of item.candidate_by_model) {
      const baseline = modelStats.baseline;
      const candidate = modelStats.candidate;
      lines.push(
        `| ${item.category} | ${baseline.calls} | ${baseline.input_tokens} | ${baseline.output_tokens} | ${baseline.cache_read_tokens} | ${formatNumber(baseline.avg_output_tokens_per_success)} | ${modelStats.model} | ${candidate.calls} | ${candidate.success_calls} | ${candidate.error_calls} | ${candidate.input_tokens} | ${candidate.output_tokens} | ${candidate.cache_read_tokens} | ${candidate.cache_write_tokens} | ${formatNumber(candidate.avg_output_tokens_per_success)} |`
      );
    }
  }
  lines.push("");
  lines.push("## Dataset Breakdown");
  lines.push("");
  lines.push("| Dataset | Cases | Judged | Baseline Avg | Candidate Avg | Ratio | Non-loss |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|");
  for (const dataset of summary.datasets) {
    lines.push(
      `| ${dataset.dataset} | ${dataset.case_count} | ${dataset.judged_count} | ${formatNumber(dataset.baseline_avg)} | ${formatNumber(dataset.candidate_avg)} | ${formatNumber(dataset.quality_ratio_on_success)} | ${formatPercent(dataset.candidate_win_rate)} |`
    );
  }
  lines.push("");
  lines.push("## SmartRouter Audit");
  lines.push("");
  lines.push(`- Audit matched: ${summary.audit.audit_matched_count}/${summary.audit.audit_case_count}`);
  lines.push(
    `- Candidate audit matched: ${summary.audit.candidate_audit_matched_count}/${summary.audit.candidate_success_count}`
  );
  lines.push(`- Selected models: ${formatDistribution(summary.audit.selected_model_distribution)}`);
  lines.push(`- Provider models: ${formatDistribution(summary.audit.provider_model_distribution)}`);
  lines.push(`- Smart stages: ${formatDistribution(summary.audit.smart_stage_distribution)}`);
  lines.push(`- Smart tiers: ${formatDistribution(summary.audit.smart_tier_distribution)}`);
  lines.push(`- Smart analyzers: ${formatDistribution(summary.audit.smart_analyzer_distribution)}`);
  lines.push(`- Classifier models: ${formatDistribution(summary.audit.classifier_model_distribution)}`);
  lines.push(`- Classifier overrides: ${formatDistribution(summary.audit.classifier_override_distribution)}`);
  lines.push("");
  lines.push("## Unjudged Cases");
  lines.push("");
  if (summary.unjudged_cases.length === 0) {
    lines.push("- none");
  } else {
    for (const item of summary.unjudged_cases) {
      lines.push(
        `- ${item.case_id} (${item.category}, ${item.run_id}): baseline=${item.baseline_status}, candidate=${item.candidate_status}, judge=${item.judge_status}`
      );
    }
  }
  lines.push("");
  lines.push("## Suspicious Categories");
  lines.push("");
  if (summary.suspicious_categories.length === 0) {
    lines.push("- none");
  } else {
    for (const item of summary.suspicious_categories) {
      lines.push(
        `- ${item.category}: ${item.reason}, baseline=${formatNumber(item.baseline_avg)}, candidate=${formatNumber(item.candidate_avg)}, ratio=${formatNumber(item.quality_ratio_on_success)}`
      );
    }
  }
  lines.push("");

  return `${lines.join("\n")}\n`;
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) continue;
    const key = toCamelCase(arg.slice(2));
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      args[key] = "true";
      continue;
    }
    if (args[key] === undefined) {
      args[key] = next;
    } else if (Array.isArray(args[key])) {
      args[key].push(next);
    } else {
      args[key] = [args[key], next];
    }
    index += 1;
  }
  return args;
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

function normalizeListArg(value) {
  if (value === undefined) return [];
  const values = Array.isArray(value) ? value : [value];
  return values
    .flatMap((item) => String(item).split(","))
    .map((item) => item.trim())
    .filter(Boolean);
}

function toCamelCase(value) {
  return value.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}

function sumStatusCounts(summaries, key) {
  const counts = {};
  for (const { summary } of summaries) {
    for (const [status, count] of Object.entries(summary.status_counts?.[key] || {})) {
      counts[status] = (counts[status] || 0) + count;
    }
  }
  return counts;
}

function sumDistributions(distributions) {
  const counts = {};
  for (const distribution of distributions) {
    for (const [key, value] of Object.entries(distribution || {})) {
      counts[key] = (counts[key] || 0) + value;
    }
  }
  return counts;
}

function weightedRate(summaries, key, denominator) {
  if (!denominator) return null;
  return round(
    sum(
      summaries.map(
        ({ summary }) =>
          (summary.reliability?.[key] ?? 0) * (summary.case_count || 0)
      )
    ) / denominator
  );
}

function rate(rows, predicate) {
  if (rows.length === 0) return null;
  return round(rows.filter(predicate).length / rows.length);
}

function average(values) {
  const validValues = values.filter((value) => typeof value === "number");
  if (validValues.length === 0) return null;
  return round(sum(validValues) / validValues.length);
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

function numberValue(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function firstPositiveNumber(...values) {
  for (const value of values) {
    const number = numberValue(value);
    if (number > 0) return number;
  }
  return 0;
}

function round(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return Math.round(value * 10000) / 10000;
}

function uniqueValues(values) {
  return Array.from(new Set(values.map((value) => value ?? "missing"))).sort();
}

function formatNumber(value) {
  if (value === null || value === undefined) return "n/a";
  return String(value);
}

function formatPercent(value) {
  if (value === null || value === undefined) return "n/a";
  return `${(value * 100).toFixed(2)}%`;
}

function formatListValue(value) {
  if (Array.isArray(value)) return value.join(", ");
  return String(value ?? "missing");
}

function formatDistribution(distribution) {
  const entries = Object.entries(distribution || {}).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return "none";
  const total = sum(entries.map(([, count]) => count));
  return entries
    .map(([key, count]) => `${key} ${formatPercent(count / total)} (${count})`)
    .join("<br>");
}

function createCombinedId() {
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ].join("");
  return `combined_${stamp}`;
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
