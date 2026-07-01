# Smart Router Project Plan

This plan describes how to evolve Claude Code Router from a static model router into the API-server-side smart routing orchestration layer described in `smart_routing.md`.

## Goal

Turn CCR into an orchestration layer that routes each coding-agent request based on:

- Session history
- Workflow stage
- Task risk
- Retry and failure signals
- Configured cost/quality policy

The existing provider forwarding, transformer chain, streaming, fallback, and config system should remain intact. The smart router should still output the existing CCR route format:

```text
provider,model
```

## Progress

- Phase 1: Smart Router MVP - completed
- Phase 2: Session Store - completed
- Phase 3: Task Analyzer - completed
- Phase 4: Risk Detector - completed
- Phase 5: Policy Engine - completed
- Phase 6: Escalation Engine - completed
- Phase 7: Logging And Observability - completed
- Phase 8: UI And CLI Configuration - completed
- Phase 9: Fallback Compatibility - completed
- Phase 10: Tests - completed

## Target Architecture

```text
Claude Code / Agent
  -> CCR API Server
    -> Smart Router
      -> Session Store
      -> Task Analyzer
      -> Risk Detector
      -> Workflow State Machine
      -> Policy Engine
    -> Existing Provider Router
    -> Existing Transformers
    -> Model Provider
```

## Phase 1: Smart Router MVP

Objective: Add smart routing without breaking existing static routing.

Add a new config block:

```json
{
  "Router": {
    "default": "smart-coding-balanced"
  },
  "SmartRouter": {
    "enabled": true,
    "defaultPolicy": "balanced",
    "policies": {
      "balanced": {
        "intent": "openrouter,anthropic/claude-sonnet-4",
        "plan": "openrouter,anthropic/claude-sonnet-4",
        "implement": "glm,glm-4.6",
        "verify": "deepseek,deepseek-chat",
        "fix": "deepseek,deepseek-chat",
        "review": "openrouter,anthropic/claude-sonnet-4"
      }
    }
  }
}
```

Modify `packages/core/src/utils/router.ts` so routing order becomes:

```text
1. explicit provider,model
2. custom router
3. smart router, if model starts with smart-coding- or SmartRouter.enabled
4. existing static CCR router
```

Create new core files:

```text
packages/core/src/smart-routing/
  index.ts
  types.ts
  session-store.ts
  task-analyzer.ts
  risk-detector.ts
  state-machine.ts
  policy-engine.ts
```

MVP behavior:

```text
INTENT/PLAN/REVIEW -> premium model
IMPLEMENT          -> execution model
VERIFY             -> cheap model
FIX                -> cheap model, escalate on repeated failure
HIGH RISK          -> premium model
```

## Phase 2: Session Store

Objective: Make routing session-aware.

CCR already extracts `sessionId` from `metadata.user_id` in `packages/core/src/utils/router.ts`. Reuse that.

Implement session state:

```ts
interface SmartSessionState {
  sessionId: string;
  taskId?: string;
  stage: "intent" | "plan" | "implement" | "verify" | "fix" | "review" | "done";
  risk: "low" | "medium" | "high";
  attemptCount: number;
  sameErrorCount: number;
  lastErrorHash?: string;
  modelsUsed: string[];
  updatedAt: number;
}
```

Start with an in-memory LRU cache, similar to the existing `sessionUsageCache`.

Later add optional persistence:

```json
{
  "SmartRouter": {
    "sessionStore": {
      "type": "file",
      "path": "~/.claude-code-router/smart-sessions"
    }
  }
}
```

## Phase 3: Task Analyzer

Objective: Infer workflow stage from each request.

Implement deterministic heuristics first.

Signals:

```text
PLAN:
- req.body.thinking exists
- prompt includes "plan", "design", "architecture", "approach"
- Claude Code Plan Mode style request

IMPLEMENT:
- prompt includes "implement", "modify", "edit", "create file", "write code"
- recent assistant/tool calls involved file edits

VERIFY:
- prompt includes "test", "lint", "typecheck", "build", "run"
- tool result contains test/build/lint output

FIX:
- prompt includes "fix", "failing", "error", "stack trace"
- previous VERIFY failed

REVIEW:
- prompt includes "review", "audit", "security review", "final check"
- user asks for code review or final validation

INTENT:
- default early-stage state
- requirement clarification or exploration
```

Return:

```ts
interface TaskAnalysis {
  stage: SmartStage;
  confidence: number;
  signals: string[];
}
```

Keep confidence and signals visible in logs for debugging.

## Phase 4: Risk Detector

Objective: Upgrade high-risk work to strong models.

Implement keyword and path heuristics.

High risk:

```text
auth, oauth, jwt, session, permission, rbac
payment, stripe, billing, invoice
security, vulnerability, xss, csrf, injection
migration, schema, database, sql
infra, deploy, kubernetes, terraform, ci, production
```

Medium risk:

```text
api change
multi-file refactor
schema change
public interface
dependency upgrade
```

Low risk:

```text
docs
formatting
tests
styling
copy changes
small UI changes
```

Return:

```ts
interface RiskAnalysis {
  risk: "low" | "medium" | "high";
  reasons: string[];
}
```

Rule:

```text
high risk always routes to premium model unless policy explicitly disables escalation
```

## Phase 5: Policy Engine

Objective: Make model selection configurable.

Policy input:

```ts
{
  stage,
  risk,
  attemptCount,
  sameErrorCount,
  tokenCount,
  currentRequestedModel,
  sessionState
}
```

Policy output:

```ts
{
  route: "provider,model",
  reason: string,
  escalation?: boolean
}
```

Support three built-in policies:

```text
cheap:
  most stages use cheap/execution models
  premium only for high risk or repeated failure

balanced:
  plan/review/high-risk use premium
  implement uses execution
  verify/fix starts cheap

premium:
  most stages use premium
```

Example config:

```json
{
  "SmartRouter": {
    "policies": {
      "balanced": {
        "models": {
          "premium": "openrouter,anthropic/claude-sonnet-4",
          "execution": "glm,glm-4.6",
          "cheap": "deepseek,deepseek-chat"
        },
        "stages": {
          "intent": "premium",
          "plan": "premium",
          "implement": "execution",
          "verify": "cheap",
          "fix": "cheap",
          "review": "premium"
        },
        "escalation": {
          "retryThreshold": 2,
          "sameErrorThreshold": 2,
          "highRiskTo": "premium"
        }
      }
    }
  }
}
```

## Phase 6: Escalation Engine

Objective: Implement the core value of smart routing.

Rules from `smart_routing.md`:

```text
retry >= 2:
  cheap -> execution
  execution -> premium

same_error_count >= 2:
  route to premium

high risk:
  route to premium directly
```

Implementation details:

- Hash normalized error output.
- If the same error appears again, increment `sameErrorCount`.
- If a stage repeats after failure, increment `attemptCount`.

Error hash input can start simple:

```text
hash(last user message + last tool_result error-like text)
```

## Phase 7: Logging And Observability

Objective: Make routing decisions explainable.

Add structured logs:

```json
{
  "type": "smart_routing_decision",
  "sessionId": "...",
  "stage": "fix",
  "risk": "medium",
  "attemptCount": 2,
  "sameErrorCount": 1,
  "selectedModel": "glm,glm-4.6",
  "reason": "retry threshold escalated cheap -> execution",
  "signals": ["detected_error_output", "previous_verify_failed"]
}
```

Expose optional API endpoints:

```text
GET /api/smart-routing/sessions
GET /api/smart-routing/sessions/:id
GET /api/smart-routing/decisions
```

These can later power the dashboard.

## Phase 8: UI And CLI Configuration

Objective: Let users configure smart policies without hand-editing JSON.

Update UI router panel:

- Toggle `SmartRouter.enabled`
- Select policy: cheap/balanced/premium
- Configure premium/execution/cheap models
- Configure retry thresholds
- Show recent smart routing decisions

Update CLI model selector:

- Add `Smart Routing Policy`
- Allow setting tier models:
  - premium
  - execution
  - cheap

Existing static routing should remain available.

## Phase 9: Fallback Compatibility

Objective: Integrate smart routing with existing fallback.

Current fallback uses `req.scenarioType`.

Add smart scenario types:

```ts
type RouterScenarioType =
  | "default"
  | "background"
  | "think"
  | "longContext"
  | "webSearch"
  | "smartIntent"
  | "smartPlan"
  | "smartImplement"
  | "smartVerify"
  | "smartFix"
  | "smartReview";
```

Or simpler for MVP:

```ts
req.scenarioType = "smart";
req.smartStage = stage;
```

Then config can support:

```json
{
  "fallback": {
    "smart": ["openrouter,anthropic/claude-sonnet-4"]
  }
}
```

## Phase 10: Tests

Add focused tests around:

- Explicit `provider,model` bypasses smart router
- `smart-coding-balanced` triggers smart router
- Plan request routes to premium
- Implementation request routes to execution
- Verify request routes to cheap
- High-risk prompt routes to premium
- Retry threshold escalates
- Same error threshold escalates
- Static CCR routing still works when smart routing is disabled

Test files can live near core router tests if the repo adds a test harness, or start with unit tests for the new `smart-routing` modules.

## Recommended Build Order

1. Add types and config schema informally.
2. Add `session-store.ts`.
3. Add `task-analyzer.ts`.
4. Add `risk-detector.ts`.
5. Add `policy-engine.ts`.
6. Add `smartRouter(...)` entrypoint.
7. Call smart router from existing `packages/core/src/utils/router.ts`.
8. Add logs.
9. Add basic tests.
10. Add UI/CLI support after server behavior is stable.

## MVP Acceptance Criteria

The first usable version is done when this config works:

```json
{
  "Router": {
    "default": "smart-coding-balanced"
  },
  "SmartRouter": {
    "enabled": true,
    "defaultPolicy": "balanced",
    "policies": {
      "balanced": {
        "models": {
          "premium": "openrouter,anthropic/claude-sonnet-4",
          "execution": "glm,glm-4.6",
          "cheap": "deepseek,deepseek-chat"
        }
      }
    }
  }
}
```

CCR should automatically route:

```text
planning/review/high-risk -> premium
implementation            -> execution
verify/simple fix          -> cheap
repeated failures          -> escalated model
```

This should work without changing Claude Code or the client.
