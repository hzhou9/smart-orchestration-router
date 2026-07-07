# Alpha Overlap Review

Reviewed candidate files:

- `coding_cases.jsonl`
- `benchmark_v1_bigcodebench_hard.jsonl`
- `benchmark_v1_multiswe_flash.jsonl`

Current candidate count:

```text
105 internal_mvp
+20 BigCodeBench-Hard
+20 Multi-SWE-bench Flash
=145 candidate cases
```

## Summary

Do not delete internal cases solely because they share a topic. Several internal cases intentionally reuse a domain across different task types, which is useful for routing evaluation.

The original main overlap problem was in `benchmark_v1_multiswe_flash.jsonl`: the first import pulled the first 20 rows, all from `ponylang/ponyc`. This has been fixed by re-importing with diverse sampling.

BigCodeBench-Hard has topical clusters, especially data science/plotting tasks, but the individual tasks are not exact duplicates. It can stay as a code-generation benchmark bucket, though we may later downsample plotting-heavy cases for balance.

## Recommended Alpha Handling

| Dataset | Current | Alpha Recommendation | Reason |
|---|---:|---:|---|
| `internal_mvp` | 105 | keep for review | Broad task coverage across planning, implementation, debug, tests, review, refactor, explanation. |
| `BigCodeBench-Hard` | 20 | keep 20 for now | Public benchmark; function-level Python generation; some topical clustering but acceptable for first Alpha. |
| `Multi-SWE-bench Flash` | 20 | keep as separate repo-context bucket | Re-imported with diverse sampling across 20 repos and 6 inferred languages. |

## Internal MVP Topic Reuse

These are not deletion candidates by default because they test different task categories:

| Theme | Cases | Recommendation |
|---|---|---|
| Webhook raw-body/signature | `case_debug_008`, `case_test_007`, `case_review_005` | Keep. Tests debug, test generation, and review separately. |
| Async retry helper | `case_impl_013`, `case_test_008` | Keep. Implementation vs tests. |
| Logging/privacy | `case_test_013`, `case_review_014` | Keep. Tests vs security/privacy review. |
| React frontend issues | `case_debug_009`, `case_review_004` | Keep. Different failure modes. |
| Auth/security review | `case_review_002`, `case_review_010` | Keep. Backend authorization vs frontend token storage. |

## BigCodeBench-Hard Notes

Potential topical cluster:

- `bcb_hard_0092`: K-means + scatter plot
- `bcb_hard_0093`: PCA + scatter plot
- `bcb_hard_0099`: seaborn pair plot
- `bcb_hard_0100`: time series plot
- `bcb_hard_0101`: correlation heatmap
- `bcb_hard_0108`: time series decomposition
- `bcb_hard_0139`: dataframe histograms

These are similar in library/domain, but not exact duplicates. For Alpha, keep them if we treat BigCodeBench as a public benchmark subset. For a balanced hand-curated set, downsample this cluster later.

## Multi-SWE-bench Flash Notes

The first import had this problem:

```text
repo=ponylang/ponyc
language=c
domain=compiler/typechecker/codegen
```

Examples:

- `mswe_flash_ponylang__ponyc__2261`: partial calls inherited from trait bodies
- `mswe_flash_ponylang__ponyc__2221`: triple-quoted strings
- `mswe_flash_ponylang__ponyc__2214`: character literals
- `mswe_flash_ponylang__ponyc__2205`: FFI declarations
- `mswe_flash_ponylang__ponyc__2176`: union-of-tuples conversions

That has been fixed. The current file has:

```text
20 repos
languages: c=2, rust=7, typescript=2, javascript=4, java=4, go=1
```

Keep these 20 cases in Alpha, but report them separately from single-turn generation cases because they require repository context and should eventually use a patch/execution harness.

## Proposed Alpha Shape

Current first Alpha:

```text
105 internal_mvp draft cases
20 BigCodeBench-Hard public benchmark cases
20 diverse Multi-SWE-bench Flash cases across repos/languages
=145 cases before manual review
```

## Do Not Mix These Scores Yet

Single-turn generation and repo issue-resolution should be reported separately:

- `internal_mvp` and `BigCodeBench-Hard`: can run through current pairwise judge.
- `Multi-SWE-bench Flash`: should eventually use patch/application/execution harness. Pairwise judge is useful only as a weak interim signal.
