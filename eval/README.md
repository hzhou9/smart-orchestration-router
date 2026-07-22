# Smart Routing Eval

This directory contains the Phase 2 eval system for comparing Smart Routing API quality against a baseline OpenAI-compatible model API.

The current `coding_cases.jsonl` dataset is an internal MVP dataset for validating the eval pipeline. Treat its scores as directional until cases are reviewed and benchmark/imported datasets are added. See `datasets/DATASET_METHODOLOGY.md`.

## Milestone 1 Scope

The current skeleton defines:

- Baseline provider environment variables
- Smart Routing candidate provider environment variables
- Judge provider environment variables
- Promptfoo config placeholder
- Output directory conventions

Later milestones will add datasets, pairwise judge prompts, runner scripts, aggregation, and audit-log joins.

## Environment Variables

Copy `.env.example` into your shell or CI secret store and fill in real values:

```bash
export BASELINE_API_BASE_URL="https://your-baseline-provider.example/v1"
export EVAL_JUDGE_MAX_TOKENS="1200"
export BASELINE_API_PATH="/chat/completions"
export BASELINE_MAX_TOKENS_PARAM="max_tokens"
export BASELINE_API_KEY="..."
export BASELINE_MODEL="claude-opus-4-8"

export SMART_ROUTING_API_BASE_URL="http://127.0.0.1:3456/v1"
export SMART_ROUTING_API_PATH="/messages"
export SMART_ROUTING_MAX_TOKENS_PARAM="max_tokens"
export SMART_ROUTING_API_KEY="test"
export SMART_ROUTING_MODEL="smart-coding-balanced"

export JUDGE_API_BASE_URL="https://your-judge-provider.example/v1"
export JUDGE_API_PATH="/chat/completions"
export JUDGE_MAX_TOKENS_PARAM="max_tokens"
export JUDGE_API_KEY="..."
export JUDGE_MODEL="gpt-4.1"
```

By default the runner does not inject a baseline/candidate response token budget, so models use provider defaults. To run a controlled budget experiment, set a positive integer:

```bash
export EVAL_RESPONSE_MAX_TOKENS="2000"
```

Use `none`, `off`, or `provider_default` to explicitly disable response budget injection:

```bash
export EVAL_RESPONSE_MAX_TOKENS="provider_default"
```

For GPT-5 style judge models, the runner automatically uses `max_completion_tokens`.
You can also set it explicitly:

```bash
export JUDGE_MAX_TOKENS_PARAM="max_completion_tokens"
```

## Local Smart Routing Default

For local MVP runs, start the router first:

```bash
node dist/cli.js start
```

Then point candidate traffic at:

```text
SMART_ROUTING_API_BASE_URL=http://127.0.0.1:3456/v1
SMART_ROUTING_API_PATH=/messages
```

## Runner MVP

Milestone 4 adds a lightweight runner that calls the baseline provider and Smart Routing candidate:

```bash
eval/scripts/run_eval.sh --limit 5
```

Optional arguments:

```text
--dataset eval/datasets/coding_cases.jsonl
--judge-prompt eval/prompts/judge_pairwise.md
--output-dir eval/outputs/runs
--run-id eval_20260703_001
--limit 5
--category implementation
--response-max-tokens provider_default
--judge-max-tokens 1200
--judge-fail-fast-consecutive 3
--judge-fail-fast-total 5
--judge-max-retries 2
```

`--category` can be repeated or comma-separated:

```bash
eval/scripts/run_eval.sh \
  --category implementation \
  --category test_generation \
  --run-id eval_weak_categories_001
```

Use category filtering for focused reruns after a full eval identifies weak areas. `--limit` is applied after category filtering.

The runner writes:

```text
eval/outputs/runs/<run_id>/run_config.json
eval/outputs/runs/<run_id>/raw_outputs.jsonl
eval/outputs/runs/<run_id>/judge_results.jsonl
eval/outputs/runs/<run_id>/audit_join.jsonl
eval/outputs/runs/<run_id>/summary.json
eval/outputs/runs/<run_id>/summary.md
```

Provider errors are recorded as structured results instead of crashing the run. If either baseline or candidate fails before quality judging, the judge row is marked `skipped_provider_error` so provider reliability stays separate from answer quality.

Judge 5xx provider errors are retried by default because they are often transient provider-side failures. Fatal judge provider/request failures still fail fast because they usually indicate a bad judge key, quota issue, model mismatch, or token-parameter problem. The default thresholds are 3 consecutive fatal judge failures or 5 total fatal judge failures. Tune them with:

```bash
export EVAL_JUDGE_FAIL_FAST_CONSECUTIVE=3
export EVAL_JUDGE_FAIL_FAST_TOTAL=5
export EVAL_JUDGE_MAX_RETRIES=2
```

By default, baseline traffic uses an OpenAI-compatible path:

```text
/chat/completions
```

By default, local CCR SmartRouter candidate traffic uses:

```text
/messages
```

To verify the runner without calling external APIs:

```bash
eval/scripts/run_eval.sh --limit 2 --dry-run true
```

## Classifier-Only Eval

Use classifier-only eval to compare SmartRouter task classifiers without calling
baseline, candidate, or judge models:

```bash
eval/scripts/run_classifier_eval.sh \
  --dataset eval/datasets/coding_cases.jsonl \
  --classifier-model gemini,gemini-3.1-flash-lite \
  --classifier-model forai,deepseek/deepseek-v4-flash \
  --timeout-ms 10000 \
  --request-delay-ms 1500 \
  --run-id classifier_matrix_001
```

`--classifier-model` can be repeated. Do not comma-separate multiple classifier
models, because provider-qualified model names already use a comma.
Use `--request-delay-ms` when a provider has strict RPM limits. Retryable
classifier errors such as 429 and 5xx are retried by default; tune this with
`--max-retries`.

Outputs are written to:

```text
eval/outputs/classifier_runs/<run_id>/run_config.json
eval/outputs/classifier_runs/<run_id>/classifier_results.jsonl
eval/outputs/classifier_runs/<run_id>/summary.json
eval/outputs/classifier_runs/<run_id>/summary.md
```

## Combined Reports

When a full eval is split into category or benchmark runs, combine the generated
`summary.json` files into one report:

```bash
node eval/scripts/combine_eval_runs.mjs \
  --combined-id alpha_full_001 \
  --run-id eval_cat_planning_002 \
  --run-id eval_cat_implementation_001 \
  --run-id eval_cat_debug_001
```

The script writes:

```text
eval/outputs/combined/<combined_id>/summary.json
eval/outputs/combined/<combined_id>/summary.md
```

## Dataset Validation

Validate the current legacy-compatible MVP dataset:

```bash
node eval/scripts/validate_dataset.mjs eval/datasets/coding_cases.jsonl
```

Validate a curated or imported dataset with full metadata required:

```bash
node eval/scripts/validate_dataset.mjs \
  --dataset eval/datasets/curated_v1.template.jsonl \
  --min-cases 1 \
  --strict-metadata true
```

New reviewed datasets should include dataset/source/license/difficulty/risk/review metadata. Existing `internal_mvp` rows remain runnable as legacy draft cases.

## BigCodeBench Import

Import a small BigCodeBench-Hard subset from Hugging Face:

```bash
node eval/scripts/import_bigcodebench.mjs --limit 20
```

This writes:

```text
eval/datasets/benchmark_v1_bigcodebench_hard.jsonl
```

Validate it:

```bash
node eval/scripts/validate_dataset.mjs \
  --dataset eval/datasets/benchmark_v1_bigcodebench_hard.jsonl \
  --min-cases 1 \
  --strict-metadata true
```

Run a dry-run:

```bash
eval/scripts/run_eval.sh \
  --dataset eval/datasets/benchmark_v1_bigcodebench_hard.jsonl \
  --limit 2 \
  --dry-run true \
  --run-id eval_bcb_hard_dry_run_001
```

BigCodeBench-Hard cases are marked `requires_execution: true`. Our current pairwise judge runner can compare model outputs, but the stronger long-term signal is pass/fail against the original BigCodeBench tests.

## LiveCodeBench Import

LiveCodeBench is useful for contamination-aware competitive programming/code-generation cases. The importer exists, but Hugging Face's row endpoint can be slow or unstable because rows include large hidden test payloads.

```bash
node eval/scripts/import_livecodebench.mjs \
  --limit 10 \
  --fetch-limit 20 \
  --batch-size 1 \
  --offset 1 \
  --use-curl true
```

If the endpoint is slow, skip this for the Alpha set and use the official LiveCodeBench runner or a locally downloaded dataset export later.

## Multi-SWE-bench Import

Import a diverse small Multi-SWE-bench Flash subset:

```bash
node eval/scripts/import_multiswe_bench.mjs \
  --limit 20 \
  --strategy diverse \
  --max-scan 300
```

This writes:

```text
eval/datasets/benchmark_v1_multiswe_flash.jsonl
```

Multi-SWE-bench cases are repository issue-resolution tasks. They are marked `requires_repo_context: true` and `requires_execution: true`, so they should be reviewed separately from single-turn code-generation cases.

## Aggregation

Every runner execution writes a machine-readable and human-readable summary:

```text
summary.json
summary.md
```

The summary keeps quality and reliability separate:

```text
quality_ratio_on_success
candidate_win_rate
near_tie_rate
baseline_provider_error_rate
candidate_provider_error_rate
judge_error_rate
```

To regenerate a summary without rerunning model calls:

```bash
node eval/scripts/aggregate_results.mjs --run-dir eval/outputs/runs/<run_id>
```

By default, aggregation scans local CCR audit logs from:

```text
~/.claude-code-router/logs/audit*.jsonl
```

To join against a specific audit file or directory:

```bash
node eval/scripts/aggregate_results.mjs \
  --run-dir eval/outputs/runs/<run_id> \
  --audit-path ~/.claude-code-router/logs/audit-20260703.jsonl
```

The audit join writes `audit_join.jsonl` and adds routing distribution fields to the summary:

```text
selected_model_distribution
provider_model_distribution
smart_stage_distribution
smart_risk_distribution
smart_tier_distribution
```

## Expected Session Convention

Every eval request should use an isolated session ID:

```text
eval_<run_id>_<case_id>_<variant>
```

Examples:

```text
eval_20260703_001_case_001_baseline
eval_20260703_001_case_001_smart
```

Candidate requests should send both:

```text
x-session-id: eval_<run_id>_<case_id>_smart
```

and:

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
