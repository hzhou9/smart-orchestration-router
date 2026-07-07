import { createWriteStream, existsSync, readdirSync, statSync, unlinkSync } from "fs";
import { mkdir } from "fs/promises";
import { basename, dirname, extname, join } from "path";
import { homedir } from "os";

const REDACTED = "[REDACTED]";
const SENSITIVE_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "api_key",
  "apikey",
  "api-key",
  "x-api-key",
  "access_token",
  "access-token",
  "refresh_token",
  "refresh-token",
  "id_token",
  "id-token",
  "auth_token",
  "auth-token",
  "bearer_token",
  "bearer-token",
  "secret",
  "client_secret",
  "client-secret",
  "password",
  "passwd",
  "cookie",
  "set-cookie",
]);

export interface AuditLogConfig {
  enabled?: boolean;
  path?: string;
  includeHeaders?: boolean;
  includeResponse?: boolean;
  maxBodyChars?: number;
  rotate?: {
    maxSizeMB?: number;
    maxFiles?: number;
  };
  sampling?: {
    rate?: number;
  };
}

export interface AuditLogEvent {
  req: any;
  provider?: any;
  requestBody?: any;
  responseBody?: any;
  responseMeta?: Record<string, any>;
  metrics?: Record<string, any>;
  error?: any;
  fallback?: boolean;
}

export class AuditLogger {
  private targets = new Map<
    string,
    {
      activePath: string;
      stream: ReturnType<typeof createWriteStream>;
      bytesWritten: number;
      rollIndex: number;
    }
  >();

  async log(config: AuditLogConfig | boolean | undefined, event: AuditLogEvent) {
    const normalized = normalizeConfig(config);
    if (!normalized.enabled) {
      return;
    }
    if (!shouldSample(normalized.sampling?.rate)) {
      return;
    }

    const basePath =
      expandHomePath(normalized.path) ||
      join(homedir(), ".claude-code-router", "logs", "audit-%DATE%.jsonl");
    const filePath = resolveDatePath(basePath, new Date());
    const maxBodyChars = normalized.maxBodyChars ?? 200000;
    const req = event.req;
    const responseUsage = extractUsage(event.responseBody);

    const record = {
      schemaVersion: 2,
      type: "llm_audit",
      eventId: createEventId(),
      timestamp: new Date().toISOString(),
      requestId: req?.id,
      method: req?.method,
      url: req?.url,
      ip: req?.ip,
      hostname: req?.hostname,
      userAgent: req?.headers?.["user-agent"],
      session: {
        sessionId: req?.sessionId,
        metadataUserId: req?.body?.metadata?.user_id,
        headerSessionId: req?.headers?.["x-session-id"],
        ccrSessionId: req?.headers?.["x-ccr-session-id"],
      },
      routing: {
        requestedModel:
          req?.auditOriginalBody?.model || req?.body?.model || event.requestBody?.model,
        selectedModel:
          req?.auditSelectedModel ||
          req?.selectedModelFull ||
          (event.provider?.name && event.requestBody?.model
            ? `${event.provider.name},${event.requestBody.model}`
            : undefined),
        provider: event.provider?.name || req?.provider,
        providerModel: event.requestBody?.model || req?.model,
        scenarioType: req?.scenarioType,
        smartStage: req?.smartStage,
        smartAnalyzer: req?.smartAnalyzer,
        smartClassifier: req?.smartClassifier,
        smartRisk: req?.smartRisk,
        smartReason: req?.smartReason,
        smartEscalation: req?.smartEscalation,
        smartPolicyName: req?.smartPolicyName,
        smartConfidence: req?.smartConfidence,
        smartSignals: req?.smartSignals,
        smartRiskReasons: req?.smartRiskReasons,
        smartAttemptCount: req?.smartAttemptCount,
        smartSameErrorCount: req?.smartSameErrorCount,
        smartTier: req?.smartTier,
        smartTarget: req?.smartTarget,
        smartCandidateModels: req?.smartCandidateModels,
        fallback: Boolean(event.fallback),
      },
      user: collectUserProperties(req, normalized.includeHeaders === true),
      input: truncateDeep(
        {
          original: req?.auditOriginalBody,
          providerRequest: event.requestBody,
        },
        maxBodyChars
      ),
      response:
        normalized.includeResponse === false
          ? undefined
          : truncateDeep(event.responseBody, maxBodyChars),
      responseMeta: event.responseMeta,
      metrics: {
        inputTokens: req?.tokenCount,
        outputTokens: responseUsage?.outputTokens,
        totalTokens: responseUsage?.totalTokens,
        providerLatencyMs: event.metrics?.providerLatencyMs,
        totalLatencyMs: event.metrics?.totalLatencyMs,
        ...event.metrics,
      },
      outcome: {
        ok: !event.error,
        providerStatus: event.responseMeta?.status,
        errorCode: event.error?.code,
        errorStatusCode: event.error?.statusCode,
        stream: event.responseMeta?.stream === true,
        responseCaptured: event.responseMeta?.bodyCaptured === true,
      },
      error: event.error ? serializeError(event.error) : undefined,
    };

    await this.appendJsonLine(filePath, sanitize(record), normalized);
  }

  private async appendJsonLine(
    filePath: string,
    record: unknown,
    config: AuditLogConfig
  ) {
    const line = `${JSON.stringify(record)}\n`;
    const byteLength = Buffer.byteLength(line);
    const target = await this.getWriteTarget(filePath, byteLength, config);

    await new Promise<void>((resolve, reject) => {
      target.stream.write(line, (error: Error | null | undefined) => {
        if (error) reject(error);
        else resolve();
      });
    });
    target.bytesWritten += byteLength;
  }

  private async getWriteTarget(
    basePath: string,
    incomingBytes: number,
    config: AuditLogConfig
  ) {
    await mkdir(dirname(basePath), { recursive: true });

    let target = this.targets.get(basePath);
    if (!target) {
      const existingBytes = existsSync(basePath) ? statSync(basePath).size : 0;
      target = {
        activePath: basePath,
        stream: createWriteStream(basePath, { flags: "a" }),
        bytesWritten: existingBytes,
        rollIndex: 0,
      };
      this.targets.set(basePath, target);
    }

    const maxBytes = (config.rotate?.maxSizeMB ?? 256) * 1024 * 1024;
    if (target.bytesWritten + incomingBytes > maxBytes) {
      target.stream.end();
      target.rollIndex += 1;
      target.activePath = rolledPath(basePath, target.rollIndex);
      target.stream = createWriteStream(target.activePath, { flags: "a" });
      target.bytesWritten = existsSync(target.activePath)
        ? statSync(target.activePath).size
        : 0;
      cleanupOldFiles(basePath, config.rotate?.maxFiles ?? 30);
    }

    return target;
  }
}

function expandHomePath(pathValue?: string): string | undefined {
  if (!pathValue) return undefined;
  if (pathValue === "~") return homedir();
  if (pathValue.startsWith("~/")) {
    return join(homedir(), pathValue.slice(2));
  }
  return pathValue;
}

function resolveDatePath(pathValue: string, date: Date): string {
  const datePart = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("");
  return pathValue.replace(/%DATE%/g, datePart);
}

function rolledPath(basePath: string, rollIndex: number): string {
  const ext = extname(basePath);
  const withoutExt = ext ? basePath.slice(0, -ext.length) : basePath;
  return `${withoutExt}-${Date.now()}-${rollIndex}${ext}`;
}

function cleanupOldFiles(basePath: string, maxFiles: number) {
  if (!maxFiles || maxFiles <= 0) return;
  try {
    const dir = dirname(basePath);
    const ext = extname(basePath);
    const prefix = basename(basePath, ext).replace(/-\d{13}-\d+$/, "");
    const candidates = readdirSync(dir)
      .filter((file) => file.startsWith(prefix) && file.endsWith(ext))
      .map((file) => {
        const path = join(dir, file);
        return { path, mtimeMs: statSync(path).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const candidate of candidates.slice(maxFiles)) {
      unlinkSync(candidate.path);
    }
  } catch {
    // Audit logging must never break model serving because retention cleanup failed.
  }
}

function normalizeConfig(config: AuditLogConfig | boolean | undefined): AuditLogConfig {
  if (config === true) return { enabled: true };
  if (config === false || config === undefined) return { enabled: false };
  return config;
}

function shouldSample(rate?: number): boolean {
  if (rate === undefined || rate >= 1) return true;
  if (rate <= 0) return false;
  return Math.random() < rate;
}

function collectUserProperties(req: any, includeHeaders: boolean) {
  const body = req?.auditOriginalBody || req?.body || {};
  return sanitize({
    metadata: body.metadata,
    headers: includeHeaders ? req?.headers : undefined,
    params: req?.params,
    query: req?.query,
  });
}

function sanitize(value: any): any {
  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item));
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const output: Record<string, any> = {};
  for (const [key, child] of Object.entries(value)) {
    output[key] = isSensitiveKey(key) ? REDACTED : sanitize(child);
  }
  return output;
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return (
    SENSITIVE_KEYS.has(normalized) ||
    normalized.endsWith("_secret") ||
    normalized.endsWith("-secret") ||
    normalized.endsWith("_password") ||
    normalized.endsWith("-password")
  );
}

function truncateDeep(value: any, maxChars: number): any {
  const serialized = JSON.stringify(sanitize(value));
  if (!serialized || serialized.length <= maxChars) {
    return sanitize(value);
  }

  return {
    truncated: true,
    maxBodyChars: maxChars,
    preview: serialized.slice(0, maxChars),
  };
}

function serializeError(error: any) {
  return {
    name: error?.name,
    message: error?.message || String(error),
    code: error?.code,
    statusCode: error?.statusCode,
  };
}

function extractUsage(responseBody: any) {
  const usage = responseBody?.usage;
  if (!usage) return undefined;
  return {
    outputTokens:
      usage.output_tokens ||
      usage.completion_tokens ||
      usage.outputTokens ||
      usage.completionTokens,
    totalTokens: usage.total_tokens || usage.totalTokens,
  };
}

function createEventId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const auditLogger = new AuditLogger();
