import { ConfigService } from "../services/config";
import { collectRequestText } from "./task-analyzer";
import { analyzeSmartTask } from "./analyzer-registry";
import { detectRisk } from "./risk-detector";
import { selectSmartRoute, resolvePolicyName } from "./policy-engine";
import { smartSessionStore } from "./session-store";
import { smartRoutingDecisionHistory } from "./decision-history";
import { SmartRouteResult, SmartRouterConfig } from "./types";

export function isSmartRoutingModel(model?: string): boolean {
  return typeof model === "string" && model.startsWith("smart-coding-");
}

export async function routeSmartRequest(
  req: any,
  tokenCount: number,
  configService: ConfigService
): Promise<SmartRouteResult | undefined> {
  if (isExplicitNonSmartModel(req.body?.model)) {
    return undefined;
  }

  const routerConfig = configService.get<any>("Router");
  const requestedModel = isSmartRoutingModel(req.body?.model)
    ? req.body.model
    : routerConfig?.default;
  if (!isSmartRoutingModel(requestedModel)) {
    return undefined;
  }

  const config = {
    ...(configService.get<SmartRouterConfig>("SmartRouter") || {}),
    providers: configService.get<any[]>("providers") || [],
  } as SmartRouterConfig;
  if (config.enabled === false) {
    return undefined;
  }

  const policyName = resolvePolicyName(requestedModel, config.defaultPolicy);
  const sessionId = getSmartSessionId(req);
  const session = smartSessionStore.get(sessionId);
  const analysis = await analyzeSmartTask(req, session, config);
  const risk = detectRisk(collectRequestText(req));
  const turnSession = smartSessionStore.previewTurn(sessionId, {
    stage: analysis.stage,
    risk: risk.risk,
    errorHash: analysis.errorHash,
    failureDetected: analysis.failureDetected,
    signals: analysis.signals,
    riskReasons: risk.reasons,
  });

  const decision = selectSmartRoute({
    requestedModel,
    policyName,
    tokenCount,
    analysis,
    risk,
    sessionState: turnSession,
    config,
  });

  if (!decision) {
    req.log?.warn(
      {
        type: "smart_routing_no_route",
        sessionId,
        policyName,
        requestedModel,
        stage: analysis.stage,
        risk: risk.risk,
        attemptCount: turnSession.attemptCount,
        sameErrorCount: turnSession.sameErrorCount,
      },
      "Smart router could not select a route"
    );
    return undefined;
  }

  const updatedSession = smartSessionStore.recordDecision(sessionId, {
    stage: analysis.stage,
    risk: risk.risk,
    selectedModel: decision.route,
    reason: decision.reason,
    errorHash: analysis.errorHash,
    failureDetected: analysis.failureDetected,
    signals: analysis.signals,
    riskReasons: risk.reasons,
  });
  const decisionRecord = smartRoutingDecisionHistory.add({
    sessionId: updatedSession.sessionId,
    turnCount: updatedSession.turnCount,
    policyName,
    requestedModel,
    tokenCount,
    previousStage: updatedSession.previousStage,
    stage: analysis.stage,
    analyzer: analysis.analyzer,
    confidence: analysis.confidence,
    failureDetected: analysis.failureDetected,
    risk: risk.risk,
    riskReasons: risk.reasons,
    attemptCount: updatedSession.attemptCount,
    sameErrorCount: updatedSession.sameErrorCount,
    modelsUsed: updatedSession.modelsUsed,
    selectedModel: decision.route,
    tier: decision.tier,
    target: decision.target,
    reason: decision.reason,
    escalation: decision.escalation,
    signals: analysis.signals,
  });

  req.log?.info(
    {
      type: "smart_routing_decision",
      decisionId: decisionRecord.id,
      sessionId: updatedSession.sessionId,
      turnCount: updatedSession.turnCount,
      policyName,
      requestedModel,
      tokenCount,
      previousStage: updatedSession.previousStage,
      stage: analysis.stage,
      confidence: analysis.confidence,
      failureDetected: analysis.failureDetected,
      risk: risk.risk,
      riskReasons: risk.reasons,
      attemptCount: updatedSession.attemptCount,
      sameErrorCount: updatedSession.sameErrorCount,
      stageCounts: updatedSession.stageCounts,
      modelsUsed: updatedSession.modelsUsed,
      selectedModel: decision.route,
      tier: decision.tier,
      target: decision.target,
      reason: decision.reason,
      escalation: decision.escalation,
      signals: analysis.signals,
      analyzer: analysis.analyzer,
    },
    "Smart routing decision"
  );

  return {
    model: decision.route,
    stage: analysis.stage,
    analyzer: analysis.analyzer,
    classifier: analysis.classifier,
    risk: risk.risk,
    reason: decision.reason,
    signals: analysis.signals,
    escalation: decision.escalation,
    session: updatedSession,
    policyName,
    confidence: analysis.confidence,
    riskReasons: risk.reasons,
    requestedModel,
    tier: decision.tier,
    target: decision.target,
    candidateModels: config.policies?.[policyName]?.models || {},
    attemptCount: updatedSession.attemptCount,
    sameErrorCount: updatedSession.sameErrorCount,
  };
}

function isExplicitNonSmartModel(model?: string): boolean {
  return typeof model === "string" && model.includes(",") && !isSmartRoutingModel(model);
}

function getSmartSessionId(req: any): string | undefined {
  if (req.sessionId) {
    return req.sessionId;
  }
  if (typeof req.body?.metadata?.user_id === "string") {
    return req.body.metadata.user_id;
  }
  const headerSessionId =
    req.headers?.["x-session-id"] || req.headers?.["x-ccr-session-id"];
  if (Array.isArray(headerSessionId)) {
    return headerSessionId[0];
  }
  if (typeof headerSessionId === "string") {
    return headerSessionId;
  }
  return undefined;
}

export type {
  SmartModelTier,
  SmartPolicyConfig,
  SmartRisk,
  SmartRouteResult,
  SmartRouterConfig,
  SmartRoutingDecisionRecord,
  SmartSessionState,
  SmartStage,
} from "./types";
export { smartRoutingDecisionHistory } from "./decision-history";
