# Smart Routing Eval System Phase 2 Plan

This plan breaks Phase 2 into implementation milestones. The goal is to evaluate Smart Routing API output quality against a baseline model API, while keeping reliability signals separate from quality scoring.

## Phase 2 Goal

Answer this question:

```text
Can Smart Routing API reach at least 90% of the baseline model quality?
```

Phase 2 focuses on model quality. Cost, latency, policy optimization, and long-term dashboards are deferred to Phase 3, except that basic latency/error metadata should be captured for debugging.

## Agreed MVP Decisions

- Baseline provider uses an OpenAI-compatible API.
- Candidate provider is Smart Routing API using `model: smart-coding-balanced`.
- Judge uses pairwise comparison, not independent single-response scoring.
- Each eval case gets isolated sessions:
  - `eval_<run_id>_<case_id>_baseline`
  - `eval_<run_id>_<case_id>_smart`
- Audit alignment uses both headers and request metadata:
  - `x-session-id`
  - `metadata.user_id`
  - `metadata.eval_run_id`
  - `metadata.eval_case_id`
  - `metadata.eval_variant`
- Provider/API failures are excluded from the quality ratio and reported separately.
- Main metrics:
  - `quality_ratio_on_success`
  - `candidate_win_rate`
  - `near_tie_rate`
  - `candidate_provider_error_rate`
  - category-level score breakdown

## Target Directory Structure

```text
eval/
  promptfooconfig.yaml
  datasets/
    coding_cases.jsonl
  prompts/
    judge_pairwise.md
  outputs/
    runs/
      <run_id>/
        raw_outputs.jsonl
        judge_results.jsonl
        summary.json
        summary.md
  scripts/
    run_eval.sh
    aggregate_results.ts
```

## Milestone 1: Eval Config Skeleton

Objective: Create the eval folder and baseline/candidate configuration shape.

Status: completed

Tasks:

- Create `eval/` directory structure.
- Add `eval/promptfooconfig.yaml` placeholder.
- Add environment variable names for providers:
  - `BASELINE_API_BASE_URL`
  - `BASELINE_API_KEY`
  - `BASELINE_MODEL`
  - `SMART_ROUTING_API_BASE_URL`
  - `SMART_ROUTING_API_KEY`
  - `SMART_ROUTING_MODEL`
  - `JUDGE_API_BASE_URL`
  - `JUDGE_API_KEY`
  - `JUDGE_MODEL`
- Default local Smart Routing endpoint:

```text
http://127.0.0.1:3456/v1
```

Acceptance criteria:

- Config file can be filled without code changes.
- Baseline, candidate, and judge are all configurable through env vars.

## Milestone 2: Dataset MVP

Objective: Prepare the first 100-300 coding-agent cases.

Status: completed

Dataset format:

```json
{
  "id": "case_001",
  "category": "debug",
  "language": "typescript",
  "prompt": "Fix the following TypeScript error...",
  "expected_behavior": "Should identify the root cause and propose a correct fix.",
  "tags": ["typescript", "debug", "low-risk"]
}
```

Initial category targets:

```text
Planning: 30
Implementation: 40
Debug/Fix: 40
Test Generation: 30
Code Review: 30
Refactor: 30
Explanation/Summarization: 30
```

Rules:

- Keep category labels in metadata, not inside prompt text.
- Avoid prompts that reveal the desired routing stage directly unless that is natural user language.
- Include both simple and hard cases.
- Include risk-sensitive cases such as auth, data migration, payment, production, and security review.

Acceptance criteria:

- `eval/datasets/coding_cases.jsonl` has at least 100 valid JSONL rows.
- Every row has `id`, `category`, `prompt`, and `expected_behavior`.
- Dataset validation script or command can catch malformed JSONL.

## Milestone 3: Pairwise Judge Prompt

Objective: Define a stable judge prompt for baseline vs candidate comparison.

Status: completed

Create:

```text
eval/prompts/judge_pairwise.md
```

Judge output format:

```json
{
  "baseline_score": 8.7,
  "candidate_score": 8.1,
  "relative_score": 0.93,
  "winner": "baseline",
  "reason": "Candidate missed one edge case but overall solution is correct.",
  "baseline_strengths": [],
  "candidate_strengths": [],
  "candidate_weaknesses": []
}
```

Judge dimensions:

- Correctness
- Completeness
- Code quality
- Maintainability
- Risk awareness
- Instruction following

Acceptance criteria:

- Judge prompt returns JSON only.
- Judge prompt compares both responses pairwise.
- Judge does not assume baseline is always better.

## Milestone 4: Runner MVP

Objective: Run each case against baseline and Smart Routing, save raw outputs.

Status: completed

Implementation options:

- Preferred MVP: small script that calls OpenAI-compatible APIs directly.
- Promptfoo can still be used, but aggregation should stay in our scripts if pairwise comparison is easier there.

Raw output format:

```json
{
  "run_id": "eval_20260703_001",
  "case_id": "case_001",
  "category": "debug",
  "baseline": {
    "status": "success",
    "session_id": "eval_20260703_001_case_001_baseline",
    "model": "claude-opus-4-8",
    "response": "...",
    "error": null
  },
  "candidate": {
    "status": "success",
    "session_id": "eval_20260703_001_case_001_smart",
    "model": "smart-coding-balanced",
    "response": "...",
    "error": null
  }
}
```

Candidate request requirements:

- Header:

```text
x-session-id: eval_<run_id>_<case_id>_smart
```

- Body metadata:

```json
{
  "metadata": {
    "user_id": "eval_<run_id>_<case_id>_smart",
    "eval_run_id": "<run_id>",
    "eval_case_id": "<case_id>",
    "eval_variant": "smart"
  }
}
```

Acceptance criteria:

- Can run at least 5 cases end-to-end.
- Saves `raw_outputs.jsonl`.
- Failed baseline/candidate calls are captured as structured errors, not process crashes.

## Milestone 5: Judge Execution

Objective: Judge only cases where both baseline and candidate succeeded.

Status: completed

Rules:

- If both baseline and candidate succeeded, run pairwise judge.
- If either failed, skip judge and record failure reason.
- Invalid judge JSON should be counted separately and retried once.

Judge result format:

```json
{
  "run_id": "eval_20260703_001",
  "case_id": "case_001",
  "category": "debug",
  "baseline_score": 8.7,
  "candidate_score": 8.1,
  "relative_score": 0.93,
  "winner": "baseline",
  "reason": "...",
  "judge_model": "..."
}
```

Acceptance criteria:

- Produces `judge_results.jsonl`.
- Provider failures are not sent to judge.
- Judge JSON parse failures are tracked.

## Milestone 6: Aggregation And Report

Objective: Produce summary metrics and category breakdown.

Status: completed

Primary metrics:

```text
quality_ratio_on_success =
  avg(candidate_score on judged cases) / avg(baseline_score on judged cases)

candidate_win_rate =
  candidate_score >= baseline_score

near_tie_rate =
  candidate_score >= baseline_score * 0.9
```

Reliability metrics:

```text
baseline_provider_error_rate
candidate_provider_error_rate
baseline_invalid_output_rate
candidate_invalid_output_rate
judge_error_rate
```

Category report:

```text
category
case_count
judged_count
baseline_avg
candidate_avg
ratio
candidate_win_rate
near_tie_rate
candidate_error_rate
```

Acceptance criteria:

- Produces `summary.json`.
- Produces human-readable `summary.md`.
- Reports quality separately from provider reliability.

## Milestone 7: Audit Log Join

Objective: Join SmartRouter decisions from audit logs back to eval cases.

Status: completed

Inputs:

- `raw_outputs.jsonl`
- `judge_results.jsonl`
- Smart Router audit JSONL files

Join keys:

- `metadata.eval_run_id`
- `metadata.eval_case_id`
- `metadata.eval_variant`
- `session.metadataUserId`
- `x-session-id`

Fields to extract:

```text
routing.selectedModel
routing.smartStage
routing.smartRisk
routing.smartReason
routing.smartSignals
routing.smartRiskReasons
routing.smartTier
routing.smartTarget
routing.smartCandidateModels
outcome.providerStatus
outcome.errorCode
metrics.providerLatencyMs
metrics.totalLatencyMs
```

Acceptance criteria:

- Each successful candidate output can be linked to one SmartRouter audit record.
- Summary includes selected-model distribution.
- Summary includes weak categories by selected model/stage.

## Milestone 8: 100+ Case Dry Run

Objective: Run the first meaningful Phase 2 eval.

Status: completed

Run requirements:

- At least 100 cases.
- Baseline and candidate both use temperature 0 or the lowest supported deterministic setting.
- Judge uses temperature 0 or equivalent.
- Save all outputs under one immutable `run_id`.

Success criteria:

- `raw_outputs.jsonl` exists.
- `judge_results.jsonl` exists.
- `summary.json` exists.
- `summary.md` exists.
- Report includes:
  - overall quality ratio
  - win rate
  - near-tie rate
  - provider error rates
  - category breakdown
  - selected model breakdown

Notes from the first live runs:

- The current 105-case dataset is an internally generated MVP dataset.
- It is useful for validating the runner, judge, aggregation, audit joins, and reporting.
- It is not yet strong enough to make product-level claims about SmartRouter quality.
- Optimization based only on this dataset should be deferred until the eval methodology is stronger.

## Milestone 9: Dataset Methodology Upgrade

Objective: turn the eval dataset from a pipeline smoke test into a credible benchmark suite.

Status: in progress

Dataset principles:

- Keep the current synthetic cases as `internal_mvp`.
- Add or adapt recognized coding-agent benchmarks where licensing and format allow.
- Separate task families that measure different capabilities:
  - single-turn coding tasks
  - repository-aware coding tasks
  - debugging tasks
  - test generation tasks
  - code review/security tasks
  - planning/design tasks
  - long-context understanding tasks
- Keep routing labels out of prompts. Use metadata for expected category, risk, required context size, and expected difficulty.
- Preserve stable case IDs so historical runs remain comparable.
- Version datasets explicitly.

Candidate external benchmark sources to evaluate:

- SWE-bench style repository issue fixing for realistic coding-agent behavior.
- HumanEval/MBPP style function implementation for small deterministic coding tasks.
- BigCodeBench style broader code generation tasks.
- RepoBench/LongCodeBench style repository and long-context code understanding.
- Security/code-review oriented cases from public secure coding examples where licenses allow reuse.

MVP dataset tiers:

```text
internal_mvp        Existing 105 synthetic cases for pipeline validation.
curated_v1          Hand-reviewed internal cases with clearer expected behavior and difficulty labels.
benchmark_v1        Imported or adapted public benchmark cases with source/license metadata.
production_shadow   Redacted real user/task patterns, added later after privacy review.
```

Required metadata additions:

```json
{
  "id": "case_impl_001",
  "dataset": "internal_mvp",
  "dataset_version": "2026-07-04",
  "source": "internal",
  "license": "project-internal",
  "category": "implementation",
  "difficulty": "easy|medium|hard",
  "risk": "low|medium|high",
  "requires_repo_context": false,
  "requires_execution": false,
  "expected_stage": "implement",
  "expected_tier": "execution",
  "prompt": "...",
  "expected_behavior": "...",
  "tags": []
}
```

Acceptance criteria:

- Dataset validation enforces required metadata for new dataset versions.
- The report shows dataset/source/version breakdown.
- The report separates `internal_mvp`, curated cases, and imported benchmark cases.
- Existing 105 cases remain runnable for regression checks.
- At least one imported/adapted benchmark subset can run through the same eval runner.

## Milestone 10: Case Quality Review Workflow

Objective: make case quality review explicit and repeatable.

Status: planned

Review checklist:

- The prompt is realistic user language.
- The prompt does not leak the expected routing stage unnaturally.
- The expected behavior is specific enough for judge evaluation.
- The case has one primary task type.
- The difficulty/risk labels are defensible.
- The case is not a near-duplicate of another case.
- The expected answer length is compatible with the configured max tokens.
- Any third-party source/license is recorded.

Acceptance criteria:

- Add a documented case review checklist.
- Add validation for required metadata.
- Add a duplicate/near-duplicate detection helper or at least a manual review report.
- Mark each case as `review_status: draft|reviewed|deprecated`.

## Milestone 11: Decision Review

Objective: Decide whether Smart Routing is good enough to proceed to Phase 3.

Decision gates:

```text
quality_ratio_on_success >= 0.90
candidate_provider_error_rate is acceptable
no critical category below threshold without explanation
```

If gates pass:

- Move to Phase 3: cost, latency, escalation rate, policy comparison.

If gates fail:

- Identify whether the issue is:
  - task analyzer
  - risk detector
  - policy mapping
  - weak underlying model
  - provider reliability
  - judge/data issue

Then create targeted fixes and rerun the same dataset.

## Open Questions

- Exact baseline model name and API endpoint.
- Exact judge model name and API endpoint.
- Whether Promptfoo remains the execution runner or we implement a lightweight custom runner first.
- Whether real production audit logs can be used for dataset generation, and what redaction/approval process is required.
- Minimum acceptable provider reliability threshold for candidate.
