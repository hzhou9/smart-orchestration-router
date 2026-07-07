# Eval Dataset Methodology

This document defines how Smart Routing eval cases should be designed, reviewed, versioned, and interpreted.

## Current Dataset Status

`coding_cases.jsonl` is the first internal MVP dataset.

It is useful for:

- validating the runner
- validating judge execution
- validating aggregation
- validating SmartRouter audit joins
- finding obvious routing/category bugs

It is not yet enough for:

- claiming SmartRouter beats a baseline model
- tuning production policy thresholds aggressively
- making cost/quality tradeoff decisions

Scores from this dataset should be treated as directional until the dataset is reviewed and expanded.

## Dataset Tiers

| Tier | Purpose | Status |
|---|---|---|
| `internal_mvp` | Pipeline validation and early regression checks | active |
| `curated_v1` | Hand-reviewed internal cases with stronger expected behavior | planned |
| `benchmark_v1` | Adapted public benchmark cases with source/license metadata | planned |
| `production_shadow` | Redacted real usage patterns after privacy review | future |

## Target Task Families

The eval suite should measure separate capabilities instead of mixing them into one score:

- planning/design
- implementation
- debugging/fixing
- test generation
- code review/security review
- refactoring
- explanation/summarization
- long-context/repository understanding
- tool-use or execution-aware tasks, added later

## Required Metadata For New Cases

New reviewed datasets should include these fields:

```json
{
  "id": "case_impl_001",
  "dataset": "internal_mvp",
  "dataset_version": "2026-07-04",
  "source": "internal",
  "license": "project-internal",
  "category": "implementation",
  "difficulty": "easy",
  "risk": "low",
  "requires_repo_context": false,
  "requires_execution": false,
  "expected_stage": "implement",
  "expected_tier": "execution",
  "review_status": "draft",
  "prompt": "...",
  "expected_behavior": "...",
  "tags": []
}
```

## Case Design Rules

- Use realistic user language.
- Do not unnaturally reveal the intended routing stage in the prompt.
- Keep routing expectations in metadata.
- Prefer one primary task type per case.
- Make expected behavior specific enough for judge scoring.
- Include easy, medium, and hard cases in each major category.
- Include risk-sensitive cases for auth, payments, migrations, privacy, production, security, and multi-tenant systems.
- Keep case IDs stable once they are used in published runs.
- Deprecate bad cases instead of rewriting them silently.

## Public Benchmark Candidates

Evaluate licensing and format before importing anything:

- SWE-bench style repository issue fixing
- HumanEval/MBPP style function implementation
- BigCodeBench style broader code generation
- RepoBench/LongCodeBench style repository and long-context code understanding
- public secure-coding examples for code review/security cases

Imported cases should keep source, license, and adaptation notes.

## BigCodeBench-Hard Import

The first public benchmark adapter targets BigCodeBench-Hard Instruct from Hugging Face:

```bash
node eval/scripts/import_bigcodebench.mjs --limit 20
```

Imported rows use:

```text
dataset=benchmark_v1_bigcodebench_hard
source=bigcode/bigcodebench-hard
license=Apache-2.0
category=implementation
language=python
requires_execution=true
review_status=reviewed
```

These cases can run through the current pairwise judge pipeline, but their canonical evaluation should eventually execute generated code against the original BigCodeBench tests.

## LiveCodeBench Import

LiveCodeBench is a good source for contamination-aware competitive programming/code-generation tasks. The importer is available:

```bash
node eval/scripts/import_livecodebench.mjs --limit 10 --batch-size 1 --use-curl true
```

The Hugging Face row endpoint can be slow because rows include large private test payloads. For Alpha, treat LiveCodeBench as optional until we have a stable local export or official-runner integration.

## Multi-SWE-bench Flash Import

Multi-SWE-bench Flash adds realistic multilingual repository issue-resolution cases:

```bash
node eval/scripts/import_multiswe_bench.mjs --limit 20 --strategy diverse --max-scan 300
```

Imported rows use:

```text
dataset=benchmark_v1_multiswe_flash
source=ByteDance-Seed/Multi-SWE-bench-flash
license=Apache-2.0
category=implementation
requires_repo_context=true
requires_execution=true
review_status=reviewed
```

These cases are not equivalent to normal single-turn prompts. They should be included in Alpha as a separate repo-context bucket and should eventually be evaluated by the Multi-SWE-bench Docker harness.

## Review Status

Use:

```text
draft
reviewed
deprecated
```

Only `reviewed` cases should be used for product-level quality conclusions.

## Interpretation Rules

- Separate quality from provider reliability.
- Separate internal cases from public benchmark cases in reports.
- Report category-level results before overall averages.
- Treat overall score as secondary when categories are imbalanced.
- Do not optimize SmartRouter policy from a single dataset tier.
- Rerun the same immutable dataset version after policy changes.
