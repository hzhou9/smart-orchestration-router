import { ConfigProvider } from "../types/llm";
import {
  SmartAnalyzerConfig,
  SmartRouterConfig,
  SmartSessionState,
  SmartStage,
  TaskAnalysis,
  TaskClassifierResult,
} from "./types";

export interface LlmClassifierInput {
  req: any;
  session: SmartSessionState;
  config: SmartRouterConfig;
  rulesAnalysis: TaskAnalysis;
  requestText: string;
}

interface ProviderTarget {
  provider: ConfigProvider;
  model: string;
  fullModel: string;
}

const ALLOWED_STAGES: SmartStage[] = [
  "intent",
  "explain",
  "plan",
  "implement",
  "test_generation",
  "verify",
  "fix",
  "review",
  "vision",
  "done",
];

export async function classifyTaskWithLlm(
  input: LlmClassifierInput
): Promise<TaskClassifierResult> {
  const analyzerConfig = input.config.analyzer || {};
  const fullModel = getClassifierModel(analyzerConfig);
  if (!fullModel) {
    return { error: "classifier_model_missing" };
  }

  const target = resolveProviderTarget(input.config, fullModel);
  if (!target) {
    return { model: fullModel, error: "classifier_model_not_configured" };
  }

  const systemPrompt = [
    "You classify coding assistant requests for a server-side model router.",
    "Return only compact JSON. Do not answer the user request.",
    `Allowed stages: ${ALLOWED_STAGES.join(", ")}.`,
    "Choose vision when the request includes images/screenshots/mockups/Figma/visual UI inspection or asks to implement/fix from visual input.",
    "Choose explain for low-risk explanation, summarization, clarification, or casual Q&A.",
    "Choose test_generation only when the user asks to write/create/generate tests.",
    "Choose verify only when the user asks to run/check/validate existing work.",
    "Choose fix only when there is a real failure, stack trace, failing command, or explicit bug-fix request.",
    "For benchmark-style prompts that ask to implement code and mention expected exceptions, choose implement.",
  ].join("\n");

  const prompt = buildClassifierPrompt(input, analyzerConfig);
  const timeoutMs = numberOption(analyzerConfig.timeoutMs, 3000);
  const maxTokens = numberOption(analyzerConfig.maxTokens, 240);
  const startedAt = Date.now();
  const responseText = await callClassifierProvider({
    target,
    systemPrompt,
    prompt,
    timeoutMs,
    maxTokens,
  });

  const result = parseClassifierResponse(responseText);
  return {
    model: target.fullModel,
    stage: result.stage,
    confidence: result.confidence,
    signals: result.signals,
    reason: result.reason,
    raw: responseText.slice(0, 2000),
    ...(Date.now() - startedAt > timeoutMs ? { error: "classifier_timeout" } : {}),
  };
}

function getClassifierModel(config: SmartAnalyzerConfig): string | undefined {
  return (
    stringOption(config.classifierModel) ||
    stringOption(config.llmModel) ||
    stringOption(config.model)
  );
}

function buildClassifierPrompt(
  input: LlmClassifierInput,
  analyzerConfig: SmartAnalyzerConfig
): string {
  const maxPromptChars = numberOption(analyzerConfig.maxPromptChars, 8000);
  const requestText =
    input.requestText.length > maxPromptChars
      ? input.requestText.slice(-maxPromptChars)
      : input.requestText;

  return JSON.stringify(
    {
      task: "classify_smart_router_stage",
      output_schema: {
        stage: ALLOWED_STAGES,
        confidence: "number between 0 and 1",
        signals: "short string array",
        reason: "short explanation",
      },
      rules_analysis: {
        stage: input.rulesAnalysis.stage,
        confidence: input.rulesAnalysis.confidence,
        ambiguous: input.rulesAnalysis.ambiguous,
        runner_up_stage: input.rulesAnalysis.runnerUpStage,
        score_margin: input.rulesAnalysis.scoreMargin,
        signals: input.rulesAnalysis.signals,
        evidence: input.rulesAnalysis.evidence,
      },
      session: {
        stage: input.session.stage,
        risk: input.session.risk,
        attempt_count: input.session.attemptCount,
        same_error_count: input.session.sameErrorCount,
        last_signals: input.session.lastSignals,
      },
      request_text: requestText,
    },
    null,
    2
  );
}

async function callClassifierProvider(options: {
  target: ProviderTarget;
  systemPrompt: string;
  prompt: string;
  timeoutMs: number;
  maxTokens: number;
}): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const isGeminiNative = isNativeGeminiProvider(options.target.provider);
    const response = isGeminiNative
      ? await callGeminiNative(options, controller.signal)
      : await callOpenAiCompatible(options, controller.signal);
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`classifier_provider_error:${response.status}:${body.slice(0, 500)}`);
    }
    const body = await response.json();
    return extractResponseText(body);
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiNative(
  options: {
    target: ProviderTarget;
    systemPrompt: string;
    prompt: string;
    maxTokens: number;
  },
  signal: AbortSignal
): Promise<Response> {
  const url = new URL(
    `./${options.target.model}:generateContent`,
    ensureTrailingSlash(options.target.provider.api_base_url)
  );
  return fetch(url, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": options.target.provider.api_key,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: options.systemPrompt }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: options.prompt }],
        },
      ],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: options.maxTokens,
        responseMimeType: "application/json",
      },
    }),
  });
}

async function callOpenAiCompatible(
  options: {
    target: ProviderTarget;
    systemPrompt: string;
    prompt: string;
    maxTokens: number;
  },
  signal: AbortSignal
): Promise<Response> {
  return fetch(resolveOpenAiCompatibleUrl(options.target.provider.api_base_url), {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.target.provider.api_key}`,
    },
    body: JSON.stringify({
      model: options.target.model,
      messages: [
        { role: "system", content: options.systemPrompt },
        { role: "user", content: options.prompt },
      ],
      temperature: 0,
      max_tokens: options.maxTokens,
      stream: false,
    }),
  });
}

function parseClassifierResponse(text: string): Required<
  Pick<TaskClassifierResult, "stage" | "confidence" | "signals" | "reason">
> {
  const parsed = parseJsonObject(text);
  const stage = normalizeStage(parsed?.stage);
  const confidence = normalizeConfidence(parsed?.confidence);
  const signals = Array.isArray(parsed?.signals)
    ? parsed.signals.filter((signal: unknown) => typeof signal === "string").slice(0, 8)
    : [];

  return {
    stage: stage || "intent",
    confidence,
    signals,
    reason: typeof parsed?.reason === "string" ? parsed.reason.slice(0, 500) : "",
  };
}

function parseJsonObject(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return undefined;
    try {
      return JSON.parse(match[0]);
    } catch {
      return undefined;
    }
  }
}

function normalizeStage(value: unknown): SmartStage | undefined {
  if (typeof value !== "string") return undefined;
  return ALLOWED_STAGES.includes(value as SmartStage) ? (value as SmartStage) : undefined;
}

function normalizeConfidence(value: unknown): number {
  if (typeof value !== "number" || Number.isNaN(value)) return 0.6;
  return Math.max(0.35, Math.min(0.95, value));
}

function extractResponseText(body: any): string {
  const openAiText = body?.choices?.[0]?.message?.content;
  if (typeof openAiText === "string") return openAiText;

  const anthropicContent = body?.content;
  if (Array.isArray(anthropicContent)) {
    return anthropicContent
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("")
      .trim();
  }

  const geminiParts = body?.candidates?.[0]?.content?.parts;
  if (Array.isArray(geminiParts)) {
    return geminiParts
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("")
      .trim();
  }

  return typeof body === "string" ? body : JSON.stringify(body);
}

function resolveProviderTarget(
  config: SmartRouterConfig,
  fullModel: string
): ProviderTarget | undefined {
  const separatorIndex = fullModel.indexOf(",");
  if (separatorIndex <= 0) return undefined;

  const providerName = fullModel.slice(0, separatorIndex);
  const model = fullModel.slice(separatorIndex + 1);
  const providers = getConfigProviders(config);
  const provider = providers.find((candidate) => candidate.name === providerName);
  if (!provider) return undefined;

  return { provider, model, fullModel };
}

function getConfigProviders(config: SmartRouterConfig): ConfigProvider[] {
  const rootConfig = config as any;
  return Array.isArray(rootConfig.providers) ? rootConfig.providers : [];
}

function isNativeGeminiProvider(provider: ConfigProvider): boolean {
  const transformerUse = provider.transformer?.use || [];
  return (
    provider.name === "gemini" ||
    provider.api_base_url.includes("generativelanguage.googleapis.com") ||
    transformerUse.some((entry: any) => entry === "gemini" || entry?.[0] === "gemini")
  );
}

function resolveOpenAiCompatibleUrl(baseUrl: string): string {
  if (/\/chat\/completions\/?$/i.test(baseUrl)) return baseUrl;
  return `${baseUrl.replace(/\/$/, "")}/chat/completions`;
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

function stringOption(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberOption(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
