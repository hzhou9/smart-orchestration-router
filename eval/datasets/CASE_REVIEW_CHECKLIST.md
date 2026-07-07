# Eval Case Review Checklist

Use this checklist before marking a case as `reviewed`.

## Prompt Quality

- The prompt sounds like a realistic user request.
- The prompt has enough context to answer without hidden assumptions.
- The prompt does not unnaturally expose the desired router stage.
- The prompt does not include contradictory requirements.
- The task has one primary category.

## Expected Behavior

- The expected behavior is specific and judgeable.
- It lists important edge cases.
- It describes quality criteria, not a single exact wording.
- It makes clear whether code, explanation, plan, tests, or review findings are expected.

## Metadata

- `category` is correct.
- `difficulty` is defensible.
- `risk` is defensible.
- `expected_stage` matches the intended SmartRouter stage.
- `expected_tier` is a policy expectation, not a scoring target.
- `requires_repo_context` is accurate.
- `requires_execution` is accurate.
- `source` and `license` are recorded.

## Dataset Hygiene

- The case is not a near-duplicate of another case.
- The case ID is stable and unique.
- The case has a clear dataset/version.
- The prompt and expected behavior fit within configured token limits.
- Third-party text/code is allowed by its license.

## Approval

Set:

```json
"review_status": "reviewed"
```

only after the checklist passes.
