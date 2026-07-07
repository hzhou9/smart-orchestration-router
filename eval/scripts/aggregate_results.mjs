#!/usr/bin/env node
import { existsSync } from "node:fs";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const DEFAULT_AUDIT_LOG_DIR = join(homedir(), ".claude-code-router", "logs");

export async function aggregateRun(runDir, options = {}) {
  const resolvedRunDir = resolve(runDir);
  const rawOutputPath = join(resolvedRunDir, "raw_outputs.jsonl");
  const judgeOutputPath = join(resolvedRunDir, "judge_results.jsonl");
  const runConfigPath = join(resolvedRunDir, "run_config.json");
  const auditJoinPath = join(resolvedRunDir, "audit_join.jsonl");
  const summaryJsonPath = join(resolvedRunDir, "summary.json");
  const summaryMdPath = join(resolvedRunDir, "summary.md");

  const rawRows = await readJsonl(rawOutputPath);
  const judgeRows = await readJsonl(judgeOutputPath);
  const runConfig = await readJsonIfExists(runConfigPath);
  const runId = rawRows[0]?.run_id || judgeRows[0]?.run_id || null;
  const rawByCaseId = new Map(rawRows.map((row) => [row.case_id, row]));
  const auditRecords = await loadAuditRecords(
    options.auditPath || process.env.EVAL_AUDIT_PATH || DEFAULT_AUDIT_LOG_DIR,
    runId
  );
  const auditJoinRows = joinAuditRecords(rawRows, auditRecords);

  const judgedRows = judgeRows.filter((row) => row.judge?.status === "success");
  const categoryNames = Array.from(
    new Set(rawRows.map((row) => row.category).filter(Boolean))
  ).sort();

  const summary = {
    run_id: runId,
    generated_at: new Date().toISOString(),
    case_count: rawRows.length,
    judged_count: judgedRows.length,
    eval_settings: buildEvalSettings(runConfig),
    datasets: buildDimensionSummaries("dataset", rawRows, judgeRows, auditJoinRows),
    sources: buildDimensionSummaries("source", rawRows, judgeRows, auditJoinRows),
    review_statuses: buildDimensionSummaries(
      "review_status",
      rawRows,
      judgeRows,
      auditJoinRows
    ),
    difficulties: buildDimensionSummaries("difficulty", rawRows, judgeRows, auditJoinRows),
    risks: buildDimensionSummaries("risk", rawRows, judgeRows, auditJoinRows),
    quality: buildQualitySummary(judgedRows),
    reliability: buildReliabilitySummary(rawRows, judgeRows),
    categories: categoryNames.map((category) =>
      buildCategorySummary(
        category,
        rawRows.filter((row) => row.category === category),
        judgeRows.filter((row) => row.category === category),
        auditJoinRows.filter((row) => row.category === category)
      )
    ),
    status_counts: {
      baseline: countStatuses(rawRows.map((row) => row.baseline?.status)),
      candidate: countStatuses(rawRows.map((row) => row.candidate?.status)),
      judge: countStatuses(judgeRows.map((row) => row.judge?.status)),
    },
    audit: buildAuditSummary(rawRows, auditJoinRows),
    files: {
      run_config: runConfigPath,
      raw_outputs: rawOutputPath,
      judge_results: judgeOutputPath,
      audit_join: auditJoinPath,
      summary_json: summaryJsonPath,
      summary_md: summaryMdPath,
    },
  };

  summary.weak_categories = summary.categories
    .filter((category) => category.judged_count > 0)
    .filter(
      (category) =>
        category.quality_ratio_on_success !== null &&
        category.quality_ratio_on_success < 0.9
    )
    .map((category) => category.category);

  summary.unjudged_cases = rawRows
    .filter((row) => {
      const judgeRow = judgeRows.find((candidate) => candidate.case_id === row.case_id);
      return judgeRow?.judge?.status !== "success";
    })
    .map((row) => {
      const judgeRow = judgeRows.find((candidate) => candidate.case_id === row.case_id);
      return {
        case_id: row.case_id,
        category: row.category,
        baseline_status: row.baseline?.status || "missing",
        candidate_status: row.candidate?.status || "missing",
        judge_status: judgeRow?.judge?.status || "missing",
      };
    });

  summary.case_quality = judgedRows.map((row) => {
    const raw = rawByCaseId.get(row.case_id);
    return {
      case_id: row.case_id,
      category: row.category,
      case_metadata: getCaseMetadata(raw),
      baseline_score: row.judge.result.baseline_score,
      candidate_score: row.judge.result.candidate_score,
      relative_score: row.judge.result.relative_score,
      winner: row.judge.result.winner,
      baseline_latency_ms: raw?.baseline?.latency_ms ?? null,
      candidate_latency_ms: raw?.candidate?.latency_ms ?? null,
      judge_latency_ms: row.judge.latency_ms ?? null,
      routing: auditJoinRows.find((auditRow) => auditRow.case_id === row.case_id)
        ?.routing ?? null,
    };
  });

  await writeFile(
    auditJoinPath,
    auditJoinRows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    "utf8"
  );
  await writeFile(summaryJsonPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  await writeFile(summaryMdPath, renderMarkdown(summary), "utf8");

  return {
    summary,
    summaryJsonPath,
    summaryMdPath,
  };
}

function buildDimensionSummaries(field, rawRows, judgeRows, auditJoinRows) {
  const values = Array.from(
    new Set(rawRows.map((row) => getCaseMetadata(row)[field] || "missing"))
  ).sort();

  return values.map((value) => {
    const scopedRawRows = rawRows.filter(
      (row) => (getCaseMetadata(row)[field] || "missing") === value
    );
    const scopedCaseIds = new Set(scopedRawRows.map((row) => row.case_id));
    const scopedJudgeRows = judgeRows.filter((row) => scopedCaseIds.has(row.case_id));
    const scopedAuditRows = auditJoinRows.filter((row) => scopedCaseIds.has(row.case_id));
    const quality = buildQualitySummary(
      scopedJudgeRows.filter((row) => row.judge?.status === "success")
    );

    return {
      [field]: value,
      case_count: scopedRawRows.length,
      judged_count: scopedJudgeRows.filter((row) => row.judge?.status === "success")
        .length,
      baseline_avg: quality.baseline_avg,
      candidate_avg: quality.candidate_avg,
      quality_ratio_on_success: quality.quality_ratio_on_success,
      candidate_win_rate: quality.candidate_win_rate,
      candidate_strict_win_rate: quality.candidate_strict_win_rate,
      near_tie_rate: quality.near_tie_rate,
      candidate_error_rate: rate(
        scopedRawRows,
        (row) => row.candidate?.status !== "success"
      ),
      selected_model_distribution: countValues(
        scopedAuditRows
          .filter((row) => row.matched)
          .map((row) => row.routing?.selected_model)
      ),
      smart_stage_distribution: countValues(
        scopedAuditRows
          .filter((row) => row.matched)
          .map((row) => row.routing?.smart_stage)
      ),
      smart_analyzer_distribution: countValues(
        scopedAuditRows
          .filter((row) => row.matched)
          .map((row) => row.routing?.smart_analyzer)
      ),
      classifier_model_distribution: countValues(
        scopedAuditRows
          .filter((row) => row.matched)
          .map((row) => row.routing?.smart_classifier?.model)
      ),
      classifier_override_distribution: countValues(
        scopedAuditRows
          .filter((row) => row.matched)
          .flatMap((row) => getClassifierOverrides(row.routing))
      ),
    };
  });
}

function buildEvalSettings(runConfig) {
  const responseMaxTokens = runConfig?.response_max_tokens ?? null;
  return {
    response_max_tokens: responseMaxTokens,
    judge_max_tokens: runConfig?.judge_max_tokens ?? null,
    baseline_model: runConfig?.baseline?.model ?? null,
    candidate_model: runConfig?.candidate?.model ?? null,
    judge_model: runConfig?.judge?.model ?? null,
    production_response_budget_injection:
      runConfig?.production_response_budget_injection ?? "not_measured",
    caveat: responseMaxTokens
      ? "Eval results use the configured response_max_tokens for controlled comparison. Real-world results may differ when users call models without the same output budget or when provider defaults differ."
      : "Eval results do not inject a unified response_max_tokens value; baseline and candidate use provider/model defaults unless the caller or router sets an output budget. Results may differ from budget-controlled evals.",
  };
}

function buildQualitySummary(judgeRows) {
  const baselineAvg = average(
    judgeRows.map((row) => row.judge.result.baseline_score)
  );
  const candidateAvg = average(
    judgeRows.map((row) => row.judge.result.candidate_score)
  );

  return {
    baseline_avg: baselineAvg,
    candidate_avg: candidateAvg,
    quality_ratio_on_success:
      baselineAvg && baselineAvg > 0 ? round(candidateAvg / baselineAvg) : null,
    candidate_win_rate: rate(
      judgeRows,
      (row) => row.judge.result.candidate_score >= row.judge.result.baseline_score
    ),
    candidate_strict_win_rate: rate(
      judgeRows,
      (row) => row.judge.result.candidate_score > row.judge.result.baseline_score
    ),
    near_tie_rate: rate(
      judgeRows,
      (row) =>
        row.judge.result.candidate_score >= row.judge.result.baseline_score * 0.9
    ),
    baseline_wins: judgeRows.filter((row) => row.judge.result.winner === "baseline")
      .length,
    candidate_wins: judgeRows.filter((row) => row.judge.result.winner === "candidate")
      .length,
    ties: judgeRows.filter((row) => row.judge.result.winner === "tie").length,
  };
}

function getCaseMetadata(row) {
  return {
    dataset: row?.case_metadata?.dataset || "internal_mvp",
    dataset_version: row?.case_metadata?.dataset_version || "legacy",
    source: row?.case_metadata?.source || "internal",
    license: row?.case_metadata?.license || "project-internal",
    difficulty: row?.case_metadata?.difficulty || "unspecified",
    risk: row?.case_metadata?.risk || inferRiskFromTags(row?.tags),
    requires_repo_context: Boolean(row?.case_metadata?.requires_repo_context),
    requires_execution: Boolean(row?.case_metadata?.requires_execution),
    expected_stage: row?.case_metadata?.expected_stage || null,
    expected_tier: row?.case_metadata?.expected_tier || null,
    review_status: row?.case_metadata?.review_status || "draft",
  };
}

function inferRiskFromTags(tags = []) {
  if (tags.includes("high-risk")) return "high";
  if (tags.includes("medium-risk")) return "medium";
  if (tags.includes("low-risk")) return "low";
  return "unspecified";
}

function buildReliabilitySummary(rawRows, judgeRows) {
  const bothSucceededRows = rawRows.filter(
    (row) => row.baseline?.status === "success" && row.candidate?.status === "success"
  );

  return {
    baseline_provider_error_rate: rate(
      rawRows,
      (row) => isProviderFailure(row.baseline?.status)
    ),
    candidate_provider_error_rate: rate(
      rawRows,
      (row) => isProviderFailure(row.candidate?.status)
    ),
    baseline_invalid_output_rate: rate(
      rawRows,
      (row) => isInvalidOutput(row.baseline)
    ),
    candidate_invalid_output_rate: rate(
      rawRows,
      (row) => isInvalidOutput(row.candidate)
    ),
    judge_error_rate: rate(
      bothSucceededRows,
        (row) => {
        const judgeRow = judgeRows.find((candidate) => candidate.case_id === row.case_id);
        return (
          judgeRow?.judge?.status !== "success" &&
          judgeRow?.judge?.status !== "skipped_provider_error" &&
          judgeRow?.judge?.status !== "skipped_invalid_output"
        );
      }
    ),
    both_outputs_success_rate: rate(
      rawRows,
      (row) => row.baseline?.status === "success" && row.candidate?.status === "success"
    ),
  };
}

function buildCategorySummary(category, rawRows, judgeRows, auditJoinRows) {
  const judgedRows = judgeRows.filter((row) => row.judge?.status === "success");
  const quality = buildQualitySummary(judgedRows);
  const matchedAuditRows = auditJoinRows.filter((row) => row.matched);

  return {
    category,
    case_count: rawRows.length,
    judged_count: judgedRows.length,
    baseline_avg: quality.baseline_avg,
    candidate_avg: quality.candidate_avg,
    quality_ratio_on_success: quality.quality_ratio_on_success,
    candidate_win_rate: quality.candidate_win_rate,
    candidate_strict_win_rate: quality.candidate_strict_win_rate,
    near_tie_rate: quality.near_tie_rate,
    candidate_error_rate: rate(
      rawRows,
      (row) => row.candidate?.status !== "success"
    ),
    baseline_error_rate: rate(rawRows, (row) => row.baseline?.status !== "success"),
    judge_error_rate: rate(
      judgeRows,
      (row) =>
        row.judge?.status !== "success" &&
        row.judge?.status !== "skipped_provider_error" &&
        row.judge?.status !== "skipped_invalid_output"
    ),
    selected_model_distribution: countValues(
      matchedAuditRows.map((row) => row.routing?.selected_model)
    ),
    provider_model_distribution: countValues(
      matchedAuditRows.map((row) => row.routing?.provider_model)
    ),
    smart_tier_distribution: countValues(
      matchedAuditRows.map((row) => row.routing?.smart_tier)
    ),
    smart_stage_distribution: countValues(
      matchedAuditRows.map((row) => row.routing?.smart_stage)
    ),
    smart_analyzer_distribution: countValues(
      matchedAuditRows.map((row) => row.routing?.smart_analyzer)
    ),
    classifier_model_distribution: countValues(
      matchedAuditRows.map((row) => row.routing?.smart_classifier?.model)
    ),
    classifier_override_distribution: countValues(
      matchedAuditRows.flatMap((row) => getClassifierOverrides(row.routing))
    ),
  };
}

async function loadAuditRecords(auditPathValue, runId) {
  const paths = await resolveAuditPaths(auditPathValue);
  const records = [];

  for (const filePath of paths) {
    const rows = await readJsonl(filePath);
    for (const row of rows) {
      if (row?.type !== "llm_audit") {
        continue;
      }

      const metadata = getAuditMetadata(row);
      if (metadata.eval_run_id !== runId || metadata.eval_variant !== "smart") {
        continue;
      }

      records.push({
        ...row,
        __auditFile: filePath,
        __evalMetadata: metadata,
      });
    }
  }

  return records.sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
}

async function resolveAuditPaths(auditPathValue) {
  const pathValues = String(auditPathValue || "")
    .split(",")
    .map((value) => expandHomePath(value.trim()))
    .filter(Boolean);
  const paths = [];

  for (const pathValue of pathValues) {
    if (!existsSync(pathValue)) {
      continue;
    }

    const fileStat = await stat(pathValue);
    if (fileStat.isDirectory()) {
      const entries = await readdir(pathValue, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && /^audit.*\.jsonl$/.test(entry.name)) {
          paths.push(join(pathValue, entry.name));
        }
      }
      continue;
    }

    if (fileStat.isFile()) {
      paths.push(pathValue);
    }
  }

  return paths.sort();
}

function joinAuditRecords(rawRows, auditRecords) {
  return rawRows.map((row) => {
    const candidateSessionId = row.candidate?.session_id;
    const matches = auditRecords.filter((record) => {
      const metadata = record.__evalMetadata || {};
      return (
        metadata.eval_case_id === row.case_id ||
        record.session?.metadataUserId === candidateSessionId ||
        record.session?.headerSessionId === candidateSessionId
      );
    });
    const auditRecord = matches[matches.length - 1];

    if (!auditRecord) {
      return {
        run_id: row.run_id,
        case_id: row.case_id,
        category: row.category,
        candidate_session_id: candidateSessionId,
        matched: false,
        routing: null,
      };
    }

    return {
      run_id: row.run_id,
      case_id: row.case_id,
      category: row.category,
      candidate_session_id: candidateSessionId,
      matched: true,
      audit_event_id: auditRecord.eventId,
      audit_timestamp: auditRecord.timestamp,
      audit_file: auditRecord.__auditFile,
      routing: pickRoutingFields(auditRecord),
      outcome: {
        provider_status: auditRecord.outcome?.providerStatus ?? null,
        error_code: auditRecord.outcome?.errorCode ?? null,
        ok: auditRecord.outcome?.ok ?? null,
      },
      metrics: {
        provider_latency_ms: auditRecord.metrics?.providerLatencyMs ?? null,
        total_latency_ms: auditRecord.metrics?.totalLatencyMs ?? null,
      },
    };
  });
}

function buildAuditSummary(rawRows, auditJoinRows) {
  const candidateSuccessRows = rawRows.filter((row) => row.candidate?.status === "success");
  const matchedRows = auditJoinRows.filter((row) => row.matched);
  const matchedSuccessRows = candidateSuccessRows.filter(
    (row) => auditJoinRows.find((auditRow) => auditRow.case_id === row.case_id)?.matched
  );

  return {
    audit_matched_count: matchedRows.length,
    audit_case_count: rawRows.length,
    candidate_audit_matched_count: matchedSuccessRows.length,
    candidate_success_count: candidateSuccessRows.length,
    candidate_audit_match_rate: rate(
      candidateSuccessRows,
      (row) => auditJoinRows.find((auditRow) => auditRow.case_id === row.case_id)?.matched
    ),
    selected_model_distribution: countValues(
      matchedRows.map((row) => row.routing?.selected_model)
    ),
    provider_model_distribution: countValues(
      matchedRows.map((row) => row.routing?.provider_model)
    ),
    smart_stage_distribution: countValues(
      matchedRows.map((row) => row.routing?.smart_stage)
    ),
    smart_analyzer_distribution: countValues(
      matchedRows.map((row) => row.routing?.smart_analyzer)
    ),
    classifier_model_distribution: countValues(
      matchedRows.map((row) => row.routing?.smart_classifier?.model)
    ),
    classifier_override_distribution: countValues(
      matchedRows.flatMap((row) => getClassifierOverrides(row.routing))
    ),
    smart_risk_distribution: countValues(
      matchedRows.map((row) => row.routing?.smart_risk)
    ),
    smart_tier_distribution: countValues(matchedRows.map((row) => row.routing?.smart_tier)),
    scenario_type_distribution: countValues(
      matchedRows.map((row) => row.routing?.scenario_type)
    ),
    unmatched_candidate_cases: auditJoinRows
      .filter((row) => !row.matched)
      .map((row) => row.case_id),
  };
}

function pickRoutingFields(auditRecord) {
  return {
    requested_model: auditRecord.routing?.requestedModel ?? null,
    selected_model: auditRecord.routing?.selectedModel ?? null,
    provider: auditRecord.routing?.provider ?? null,
    provider_model: auditRecord.routing?.providerModel ?? null,
    scenario_type: auditRecord.routing?.scenarioType ?? null,
    smart_stage: auditRecord.routing?.smartStage ?? null,
    smart_analyzer: auditRecord.routing?.smartAnalyzer ?? null,
    smart_classifier: auditRecord.routing?.smartClassifier ?? null,
    smart_risk: auditRecord.routing?.smartRisk ?? null,
    smart_reason: auditRecord.routing?.smartReason ?? null,
    smart_escalation: auditRecord.routing?.smartEscalation ?? null,
    smart_policy_name: auditRecord.routing?.smartPolicyName ?? null,
    smart_confidence: auditRecord.routing?.smartConfidence ?? null,
    smart_signals: auditRecord.routing?.smartSignals ?? [],
    smart_risk_reasons: auditRecord.routing?.smartRiskReasons ?? [],
    smart_attempt_count: auditRecord.routing?.smartAttemptCount ?? null,
    smart_same_error_count: auditRecord.routing?.smartSameErrorCount ?? null,
    smart_tier: auditRecord.routing?.smartTier ?? null,
    smart_target: auditRecord.routing?.smartTarget ?? null,
    smart_candidate_models: auditRecord.routing?.smartCandidateModels ?? null,
  };
}

function getAuditMetadata(record) {
  return (
    record.user?.metadata ||
    record.input?.original?.metadata ||
    {}
  );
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

async function readJsonIfExists(filePath) {
  if (!existsSync(filePath)) {
    return null;
  }

  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    throw new Error(`Invalid JSON at ${filePath}: ${error.message}`);
  }
}

function renderMarkdown(summary) {
  const quality = summary.quality;
  const reliability = summary.reliability;
  const evalSettings = summary.eval_settings || {};
  const lines = [
    `# Eval Summary: ${summary.run_id || "unknown"}`,
    "",
    "## Overall",
    "",
    `- Cases: ${summary.case_count}`,
    `- Judged cases: ${summary.judged_count}`,
    `- Quality ratio on success: ${formatNumber(quality.quality_ratio_on_success)}`,
    `- Baseline avg score: ${formatNumber(quality.baseline_avg)}`,
    `- Candidate avg score: ${formatNumber(quality.candidate_avg)}`,
    `- Candidate non-loss rate: ${formatPercent(quality.candidate_win_rate)}`,
    `- Candidate strict win rate: ${formatPercent(quality.candidate_strict_win_rate)}`,
    `- Near-tie rate: ${formatPercent(quality.near_tie_rate)}`,
    `- Baseline wins: ${quality.baseline_wins}`,
    `- Candidate wins: ${quality.candidate_wins}`,
    `- Ties: ${quality.ties}`,
    "",
    "## Eval Settings",
    "",
    `- Response max tokens: ${formatResponseBudget(evalSettings.response_max_tokens)}`,
    `- Judge max tokens: ${formatSetting(evalSettings.judge_max_tokens)}`,
    `- Baseline model: ${formatSetting(evalSettings.baseline_model)}`,
    `- Candidate model: ${formatSetting(evalSettings.candidate_model)}`,
    `- Judge model: ${formatSetting(evalSettings.judge_model)}`,
    `- Production response budget injection: ${formatSetting(
      evalSettings.production_response_budget_injection
    )}`,
    `- Caveat: ${evalSettings.caveat}`,
    "",
    "## Dataset Breakdown",
    "",
    "| Dataset | Cases | Judged | Baseline Avg | Candidate Avg | Ratio | Non-loss | Model Mix | Stage Mix |",
    "|---|---:|---:|---:|---:|---:|---:|---|---|",
    ...summary.datasets.map((dataset) =>
      renderDimensionRow(dataset, "dataset")
    ),
    "",
    "## Dataset Metadata",
    "",
    `- Sources: ${formatDimensionCounts(summary.sources, "source")}`,
    `- Review statuses: ${formatDimensionCounts(
      summary.review_statuses,
      "review_status"
    )}`,
    `- Difficulties: ${formatDimensionCounts(summary.difficulties, "difficulty")}`,
    `- Risks: ${formatDimensionCounts(summary.risks, "risk")}`,
    "",
    "## Reliability",
    "",
    `- Both outputs success rate: ${formatPercent(reliability.both_outputs_success_rate)}`,
    `- Baseline provider error rate: ${formatPercent(reliability.baseline_provider_error_rate)}`,
    `- Candidate provider error rate: ${formatPercent(reliability.candidate_provider_error_rate)}`,
    `- Baseline invalid output rate: ${formatPercent(reliability.baseline_invalid_output_rate)}`,
    `- Candidate invalid output rate: ${formatPercent(reliability.candidate_invalid_output_rate)}`,
    `- Judge error rate: ${formatPercent(reliability.judge_error_rate)}`,
    "",
    "## SmartRouter Audit",
    "",
    `- Audit matched: ${summary.audit.audit_matched_count}/${summary.audit.audit_case_count}`,
    `- Candidate success audit matched: ${summary.audit.candidate_audit_matched_count}/${summary.audit.candidate_success_count}`,
    `- Candidate audit match rate: ${formatPercent(summary.audit.candidate_audit_match_rate)}`,
    `- Selected models: ${formatCounts(summary.audit.selected_model_distribution)}`,
    `- Provider models: ${formatCounts(summary.audit.provider_model_distribution)}`,
    `- Smart stages: ${formatCounts(summary.audit.smart_stage_distribution)}`,
    `- Smart analyzers: ${formatCounts(summary.audit.smart_analyzer_distribution)}`,
    `- Classifier models: ${formatCounts(summary.audit.classifier_model_distribution)}`,
    `- Classifier overrides: ${formatCounts(summary.audit.classifier_override_distribution)}`,
    `- Smart risks: ${formatCounts(summary.audit.smart_risk_distribution)}`,
    `- Smart tiers: ${formatCounts(summary.audit.smart_tier_distribution)}`,
    "",
    "## Category Breakdown",
    "",
    "| Category | Cases | Judged | Baseline Avg | Candidate Avg | Ratio | Non-loss | Strict Win | Near Tie | Candidate Errors | Model Mix | Tier Mix | Stage Mix | Analyzer Mix | Classifier Mix | Overrides |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---|---|---|---|",
    ...summary.categories.map(
      (category) =>
        `| ${category.category} | ${category.case_count} | ${category.judged_count} | ${formatNumber(category.baseline_avg)} | ${formatNumber(category.candidate_avg)} | ${formatNumber(category.quality_ratio_on_success)} | ${formatPercent(category.candidate_win_rate)} | ${formatPercent(category.candidate_strict_win_rate)} | ${formatPercent(category.near_tie_rate)} | ${formatPercent(category.candidate_error_rate)} | ${formatDistribution(category.selected_model_distribution, category.case_count)} | ${formatDistribution(category.smart_tier_distribution, category.case_count)} | ${formatDistribution(category.smart_stage_distribution, category.case_count)} | ${formatDistribution(category.smart_analyzer_distribution, category.case_count)} | ${formatDistribution(category.classifier_model_distribution, category.case_count)} | ${formatDistribution(category.classifier_override_distribution, category.case_count)} |`
    ),
    "",
    "## Status Counts",
    "",
    `- Baseline: ${formatCounts(summary.status_counts.baseline)}`,
    `- Candidate: ${formatCounts(summary.status_counts.candidate)}`,
    `- Judge: ${formatCounts(summary.status_counts.judge)}`,
  ];

  if (summary.weak_categories.length > 0) {
    lines.push("", "## Weak Categories", "");
    for (const category of summary.weak_categories) {
      lines.push(`- ${category}`);
    }
  }

  if (summary.unjudged_cases.length > 0) {
    lines.push("", "## Unjudged Cases", "");
    for (const row of summary.unjudged_cases) {
      lines.push(
        `- ${row.case_id} (${row.category}): baseline=${row.baseline_status}, candidate=${row.candidate_status}, judge=${row.judge_status}`
      );
    }
  }

  lines.push("");
  return `${lines.join("\n")}\n`;
}

function renderDimensionRow(row, field) {
  return `| ${row[field]} | ${row.case_count} | ${row.judged_count} | ${formatNumber(row.baseline_avg)} | ${formatNumber(row.candidate_avg)} | ${formatNumber(row.quality_ratio_on_success)} | ${formatPercent(row.candidate_win_rate)} | ${formatDistribution(row.selected_model_distribution, row.case_count)} | ${formatDistribution(row.smart_stage_distribution, row.case_count)} |`;
}

function average(values) {
  const valid = values.filter((value) => typeof value === "number" && !Number.isNaN(value));
  if (valid.length === 0) {
    return null;
  }
  return round(valid.reduce((sum, value) => sum + value, 0) / valid.length);
}

function rate(rows, predicate) {
  if (rows.length === 0) {
    return null;
  }
  return round(rows.filter(predicate).length / rows.length);
}

function countStatuses(statuses) {
  return statuses.reduce((counts, status) => {
    const key = status || "missing";
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
}

function countValues(values) {
  return values.reduce((counts, value) => {
    const key = value === null || value === undefined || value === "" ? "missing" : value;
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
}

function getClassifierOverrides(routing) {
  const signals = Array.isArray(routing?.smart_signals) ? routing.smart_signals : [];
  return signals
    .filter((signal) => typeof signal === "string")
    .filter((signal) => signal.startsWith("llm_stage_override:"))
    .map((signal) => signal.replace("llm_stage_override:", ""));
}

function isProviderFailure(status) {
  return status === "provider_error" || status === "request_error";
}

function isInvalidOutput(output) {
  return output?.status === "success" && !String(output.response || "").trim();
}

function round(value) {
  if (value === null || value === undefined) {
    return null;
  }
  return Math.round(value * 10000) / 10000;
}

function formatNumber(value) {
  if (value === null || value === undefined) {
    return "n/a";
  }
  return Number(value).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

function formatSetting(value) {
  if (value === null || value === undefined || value === "") {
    return "n/a";
  }
  return String(value);
}

function formatResponseBudget(value) {
  if (value === null || value === undefined || value === "") {
    return "provider_default";
  }
  return String(value);
}

function formatPercent(value) {
  if (value === null || value === undefined) {
    return "n/a";
  }
  return `${(value * 100).toFixed(2)}%`;
}

function formatCounts(counts) {
  const entries = Object.entries(counts);
  if (entries.length === 0) {
    return "none";
  }
  return entries.map(([key, value]) => `${key}=${value}`).join(", ");
}

function formatDimensionCounts(rows, field) {
  if (!rows.length) {
    return "none";
  }
  return rows.map((row) => `${row[field]}=${row.case_count}`).join(", ");
}

function formatDistribution(counts, total) {
  const entries = Object.entries(counts);
  if (entries.length === 0 || !total) {
    return "none";
  }
  return entries
    .sort((a, b) => b[1] - a[1])
    .map(([key, value]) => {
      const percent = ((value / total) * 100).toFixed(1).replace(/\.0$/, "");
      return `${shortenDistributionKey(key)} ${percent}% (${value})`;
    })
    .join("<br>");
}

function shortenDistributionKey(key) {
  if (key.includes(",")) {
    const [provider, model] = key.split(",", 2);
    return `${provider}/${shortenModelName(model)}`;
  }
  return shortenModelName(key);
}

function shortenModelName(value) {
  return String(value)
    .replace(/^claude-/, "claude-")
    .replace(/^z-ai\//, "z-ai/")
    .replace(/^gpt-/, "gpt-");
}

function expandHomePath(pathValue) {
  if (!pathValue) return pathValue;
  if (pathValue === "~") return homedir();
  if (pathValue.startsWith("~/")) {
    return join(homedir(), pathValue.slice(2));
  }
  return pathValue;
}

function parseArgs(args) {
  const parsed = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      throw new Error(`Unexpected argument: ${arg}`);
    }

    const key = arg.slice(2);
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for ${arg}`);
    }
    parsed[toCamelCase(key)] = value;
    index += 1;
  }
  return parsed;
}

function toCamelCase(value) {
  return value.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.runDir) {
    console.error("Missing required argument: --run-dir");
    process.exit(1);
  }

  aggregateRun(args.runDir, { auditPath: args.auditPath })
    .then(({ summaryJsonPath, summaryMdPath }) => {
      console.log(`Summary JSON written to ${summaryJsonPath}`);
      console.log(`Summary Markdown written to ${summaryMdPath}`);
    })
    .catch((error) => {
      console.error(error.message || error);
      process.exit(1);
    });
}
