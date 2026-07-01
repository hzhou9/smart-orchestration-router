import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { routeSmartRequest } from "../src/smart-routing";
import { router } from "../src/utils/router";
import { auditLogger } from "../src/services/audit-logger";

const SMART_CONFIG = {
  Router: {
    default: "smart-coding-balanced",
  },
  SmartRouter: {
    enabled: true,
    defaultPolicy: "balanced",
    policies: {
      balanced: {
        models: {
          premium: "gemini,gemini-3.5-flash",
          execution: "openai,gpt-4.1",
          cheap: "openai,gpt-4.1-mini",
        },
      },
    },
  },
  providers: [
    { name: "gemini", models: ["gemini-3.5-flash"] },
    { name: "openai", models: ["gpt-4.1", "gpt-4.1-mini"] },
  ],
};

const log = {
  info() {},
  warn() {},
  error() {},
};

function configService(config: Record<string, any>) {
  return {
    get<T = any>(key: string): T {
      return config[key];
    },
    getAll() {
      return config;
    },
  } as any;
}

function req(text: string, options: { model?: string; sessionId?: string } = {}) {
  return {
    body: {
      model: options.model || "smart-coding-balanced",
      metadata: options.sessionId ? { user_id: options.sessionId } : undefined,
      messages: [
        {
          role: "user",
          content: text,
        },
      ],
      system: [],
      tools: [],
    },
    headers: options.sessionId ? { "x-session-id": options.sessionId } : {},
    log,
  };
}

async function smartRoute(text: string, sessionId: string) {
  const result = await routeSmartRequest(
    req(text, { sessionId }),
    100,
    configService(SMART_CONFIG)
  );
  assert.ok(result, `expected smart route for: ${text}`);
  return result;
}

async function routeMiddlewareRequest(
  text: string,
  config: Record<string, any>,
  options: { model?: string; sessionId?: string } = {}
) {
  const request = req(text, {
    model: options.model || "claude-3-5-sonnet-20241022",
    sessionId: options.sessionId,
  });

  await router(request, undefined, {
    configService: configService(config),
    tokenizerService: {
      async countTokens() {
        return { tokenCount: 100 };
      },
      getTokenizerConfigForModel() {
        return undefined;
      },
    } as any,
  });

  return request;
}

async function run() {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  const explicit = await routeSmartRequest(
    req("Plan the implementation", {
      model: "openai,gpt-4.1",
      sessionId: `explicit-${suffix}`,
    }),
    100,
    configService(SMART_CONFIG)
  );
  assert.equal(explicit, undefined, "explicit provider,model should bypass smart router");

  assert.equal(
    (await smartRoute("Please design the architecture and create a plan.", `plan-${suffix}`)).model,
    "gemini,gemini-3.5-flash",
    "plan requests should route to premium"
  );

  assert.equal(
    (await smartRoute("Implement the router setting in the config panel.", `impl-${suffix}`)).model,
    "openai,gpt-4.1",
    "implementation requests should route to execution"
  );

  assert.equal(
    (await smartRoute("Run tests, lint, and build to verify the change.", `verify-${suffix}`)).model,
    "openai,gpt-4.1-mini",
    "verify requests should route to cheap"
  );

  const highRisk = await smartRoute(
    "Implement JWT auth session permission checks in the production middleware.",
    `risk-${suffix}`
  );
  assert.equal(highRisk.model, "gemini,gemini-3.5-flash", "high-risk work should route to premium");
  assert.equal(highRisk.risk, "high", "high-risk work should be classified as high");
  assert.equal(highRisk.escalation, true, "high-risk work should be marked as escalation");

  const retrySession = `retry-${suffix}`;
  await smartRoute("Fix the failing test error: TypeError: Cannot read properties of undefined.", retrySession);
  await smartRoute("Fix the failing test error: TypeError: Cannot read properties of undefined.", retrySession);
  const repeatedFailure = await smartRoute(
    "Fix the failing test error: TypeError: Cannot read properties of undefined.",
    retrySession
  );
  assert.equal(
    repeatedFailure.model,
    "gemini,gemini-3.5-flash",
    "same-error threshold should escalate to premium"
  );
  assert.equal(repeatedFailure.escalation, true, "same-error threshold should be marked as escalation");

  const staticRequest = await routeMiddlewareRequest(
    "Explain how this code works.",
    {
      ...SMART_CONFIG,
      Router: { default: "openai,gpt-4.1" },
      SmartRouter: { enabled: false },
    },
    { sessionId: `static-${suffix}` }
  );
  assert.equal(staticRequest.body.model, "openai,gpt-4.1", "static routing should work when smart is disabled");
  assert.equal(staticRequest.scenarioType, "default", "static routing should keep default scenario");

  const explicitRequest = await routeMiddlewareRequest(
    "Please plan the implementation.",
    SMART_CONFIG,
    { model: "openai,gpt-4.1", sessionId: `explicit-router-${suffix}` }
  );
  assert.equal(explicitRequest.body.model, "openai,gpt-4.1", "router should preserve explicit provider,model");
  assert.equal(explicitRequest.scenarioType, "default", "explicit provider,model should keep default scenario");

  const smartFallbackScenario = await routeMiddlewareRequest(
    "Fix the failing test error: ReferenceError: missingValue is not defined.",
    SMART_CONFIG,
    { sessionId: `fallback-stage-${suffix}` }
  );
  assert.equal(smartFallbackScenario.scenarioType, "smartFix", "smart fix should expose smartFix fallback scenario");
  assert.equal(smartFallbackScenario.smartStage, "fix", "smart stage should be attached to request");

  const auditDir = await mkdtemp(join(tmpdir(), "smart-routing-audit-"));
  const auditPath = join(auditDir, "audit.jsonl");
  const auditReq: any = req("Audit this request.", {
    model: "smart-coding-balanced",
    sessionId: `audit-${suffix}`,
  });
  auditReq.body.max_tokens = 300;
  auditReq.auditOriginalBody = JSON.parse(JSON.stringify(auditReq.body));
  auditReq.auditSelectedModel = "openai,gpt-4.1-mini";
  auditReq.tokenCount = 42;
  auditReq.headers.authorization = "Bearer secret-token";
  await auditLogger.log(
    {
      enabled: true,
      path: auditPath,
      includeHeaders: true,
    },
    {
      req: auditReq,
      provider: { name: "openai" },
      requestBody: {
        model: "gpt-4.1-mini",
        max_tokens: 300,
        messages: auditReq.body.messages,
      },
      responseBody: {
        id: "chatcmpl-test",
        usage: {
          input_tokens: 42,
          output_tokens: 7,
          total_tokens: 49,
        },
        choices: [{ message: { role: "assistant", content: "hello" } }],
      },
    }
  );
  const auditLines = (await readFile(auditPath, "utf8")).trim().split("\n");
  assert.equal(auditLines.length, 1, "audit logger should write one JSON line");
  const auditRecord = JSON.parse(auditLines[0]);
  assert.equal(auditRecord.routing.selectedModel, "openai,gpt-4.1-mini");
  assert.equal(auditRecord.input.original.max_tokens, 300);
  assert.equal(auditRecord.input.providerRequest.max_tokens, 300);
  assert.equal(auditRecord.metrics.inputTokens, 42);
  assert.equal(auditRecord.metrics.outputTokens, 7);
  assert.equal(auditRecord.metrics.totalTokens, 49);
  assert.equal(auditRecord.response.usage.input_tokens, 42);
  assert.equal(auditRecord.response.choices[0].message.content, "hello");
  assert.equal(auditRecord.user.headers.authorization, "[REDACTED]");
  await rm(auditDir, { recursive: true, force: true });

  console.log("smart-routing tests passed");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
