# Alpha Candidate Dataset Manifest

This file tracks datasets that are candidates for the first Alpha eval set.

## Included Candidates

| File | Cases | Dataset | Source | Status | Notes |
|---|---:|---|---|---|---|
| `coding_cases.jsonl` | 105 | `internal_mvp` | internal | draft | Good for pipeline regression; needs overlap and quality review. |
| `benchmark_v1_bigcodebench_hard.jsonl` | 20 | `benchmark_v1_bigcodebench_hard` | `bigcode/bigcodebench-hard` | reviewed metadata | Function-level Python code generation; canonical evaluation should execute BigCodeBench tests. |
| `benchmark_v1_multiswe_flash.jsonl` | 20 | `benchmark_v1_multiswe_flash` | `ByteDance-Seed/Multi-SWE-bench-flash` | reviewed metadata | Diverse repo issue-resolution sample across 20 repos and 6 inferred languages; report separately from single-turn cases. |

Current usable candidate count:

```text
105 internal_mvp
+20 BigCodeBench-Hard
+20 Multi-SWE-bench Flash
=145 Alpha candidate cases
```

## Not Counted

| File/Importer | Status | Reason |
|---|---|---|
| `curated_v1.template.jsonl` | template only | Not a real eval case. |
| `import_livecodebench.mjs` | importer available | Hugging Face rows endpoint is slow/unstable because rows include large hidden test payloads. Add LiveCodeBench after a stable local export or official-runner integration. |

## Review Goals

- Remove duplicates and near-duplicates.
- Separate single-turn generation from repo-context issue-resolution.
- Decide whether repo-context cases should be excluded from the primary pairwise quality ratio until a proper patch/execution harness exists.
- Mark reviewed internal cases as `curated_v1` only after checklist review.
