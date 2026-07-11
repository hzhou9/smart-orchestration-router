import {
  SmartModelTarget,
  SmartModelTier,
  SmartPolicyConfig,
  SmartPolicyDecision,
  SmartPolicyInput,
  SmartPolicyTarget,
  SmartRisk,
  SmartStage,
} from "./types";
import { applyEscalation } from "./escalation-engine";

const SMART_MODEL_TIERS: SmartModelTarget[] = [
  "conversation",
  "task",
  "vision",
  "premium",
  "cheap",
  "execution",
];

const DEFAULT_STAGE_TARGETS: Record<SmartStage, SmartPolicyTarget> = {
  intent: "conversation",
  explain: "conversation",
  plan: "premium",
  implement: "task",
  test_generation: "task",
  verify: "conversation",
  fix: "task",
  review: "premium",
  vision: "vision",
  done: "conversation",
};

const BUILT_IN_POLICIES: Record<string, SmartPolicyConfig> = {
  cheap: {
    stages: {
      intent: "conversation",
      explain: "conversation",
      plan: "task",
      implement: "conversation",
      test_generation: "task",
      verify: "conversation",
      fix: "conversation",
      review: "premium",
      vision: "vision",
      done: "conversation",
    },
  },
  balanced: {
    stages: DEFAULT_STAGE_TARGETS,
  },
  premium: {
    stages: {
      intent: "premium",
      explain: "task",
      plan: "premium",
      implement: "premium",
      test_generation: "premium",
      verify: "task",
      fix: "premium",
      review: "premium",
      vision: "vision",
      done: "task",
    },
  },
};

export function selectSmartRoute(input: SmartPolicyInput): SmartPolicyDecision | undefined {
  const policy = mergePolicy(input.policyName, input.config.policies?.[input.policyName]);

  let target = getStageTarget(policy, input.analysis.stage);
  let reason = `stage ${input.analysis.stage} mapped to ${formatTarget(target)}`;
  let escalated = false;

  const longContextTarget = getLongContextTarget(policy, target, input.tokenCount);
  if (longContextTarget) {
    target = longContextTarget;
    reason = `long context routed to ${formatTarget(target)}`;
  }

  const escalationDecision = applyEscalation({
    baseTarget: target,
    risk: input.risk.risk,
    sessionState: input.sessionState,
    policy,
  });

  if (escalationDecision) {
    target = escalationDecision.target;
    reason = escalationDecision.reason;
    escalated = escalationDecision.escalated;
  } else {
    const riskTarget = getRiskTarget(policy, input.risk.risk);
    if (riskTarget) {
      target = riskTarget;
      reason = `${input.risk.risk} risk routed to ${formatTarget(target)}`;
    }
  }

  const resolved = resolveTarget(target, policy);
  if (!resolved) {
    return undefined;
  }

  return {
    route: resolved.route,
    tier: resolved.tier,
    target,
    reason,
    escalation: escalated,
  };
}

export function resolvePolicyName(requestedModel: string, defaultPolicy?: string): string {
  if (requestedModel.startsWith("smart-coding-")) {
    return requestedModel.replace(/^smart-coding-/, "") || defaultPolicy || "balanced";
  }
  return defaultPolicy || "balanced";
}

function mergePolicy(policyName: string, configured?: SmartPolicyConfig): SmartPolicyConfig {
  const builtIn = BUILT_IN_POLICIES[policyName] || BUILT_IN_POLICIES.balanced;
  return {
    ...builtIn,
    ...configured,
    models: {
      ...builtIn.models,
      ...configured?.models,
    },
    stages: {
      ...builtIn.stages,
      ...configured?.stages,
    },
    risk: {
      ...builtIn.risk,
      ...configured?.risk,
    },
    escalation: {
      ...builtIn.escalation,
      ...configured?.escalation,
    },
  };
}

function getStageTarget(
  policy: SmartPolicyConfig,
  stage: SmartStage
): SmartPolicyTarget {
  const configuredStageTarget = policy.stages?.[stage];
  if (configuredStageTarget) {
    return configuredStageTarget;
  }

  const legacyDirectTarget = policy[stage];
  if (isPolicyTarget(legacyDirectTarget)) {
    return legacyDirectTarget;
  }

  return DEFAULT_STAGE_TARGETS[stage];
}

function getRiskTarget(
  policy: SmartPolicyConfig,
  risk: SmartRisk
): SmartPolicyTarget | undefined {
  return policy.risk?.[risk];
}

function resolveTarget(
  target: SmartPolicyTarget,
  policy: SmartPolicyConfig
): { route: string; tier: SmartModelTier } | undefined {
  if (isModelRoute(target)) {
    return {
      route: target,
      tier: inferTierForDirectRoute(target, policy),
    };
  }

  if (isModelTier(target)) {
    const resolvedTarget = resolveTargetAlias(target, policy);
    const route = getModelForTarget(resolvedTarget, policy);
    return route ? { route, tier: resolvedTarget } : undefined;
  }

  return undefined;
}

function inferTierForDirectRoute(
  route: string,
  policy: SmartPolicyConfig
): SmartModelTier {
  for (const tier of SMART_MODEL_TIERS) {
    const resolvedTarget = resolveTargetAlias(tier, policy);
    if (getModelForTarget(resolvedTarget, policy) === route) {
      return resolvedTarget;
    }
  }
  return "premium";
}

function isPolicyTarget(value: any): value is SmartPolicyTarget {
  return typeof value === "string" && value.length > 0;
}

function isModelTier(value: SmartPolicyTarget): value is SmartModelTier {
  return (
    value === "premium" ||
    value === "task" ||
    value === "vision" ||
    value === "conversation" ||
    value === "execution" ||
    value === "cheap"
  );
}

function isModelRoute(value: SmartPolicyTarget): boolean {
  return typeof value === "string" && value.includes(",");
}

function formatTarget(target: SmartPolicyTarget): string {
  return target;
}

function resolveTargetAlias(
  target: SmartModelTarget,
  policy: SmartPolicyConfig
): SmartModelTarget {
  if (target === "execution" && policy.models?.task) return "task";
  if (target === "cheap" && policy.models?.conversation) return "conversation";
  if (target === "task" && !policy.models?.task && policy.models?.execution) {
    return "execution";
  }
  if (
    target === "conversation" &&
    !policy.models?.conversation &&
    policy.models?.cheap
  ) {
    return "cheap";
  }
  return target;
}

function getModelForTarget(
  target: SmartModelTarget,
  policy: SmartPolicyConfig
): string | undefined {
  if (target === "task") {
    return policy.models?.task || policy.models?.execution;
  }
  if (target === "conversation") {
    return policy.models?.conversation || policy.models?.cheap;
  }
  if (target === "execution") {
    return policy.models?.execution || policy.models?.task;
  }
  if (target === "cheap") {
    return policy.models?.cheap || policy.models?.conversation;
  }
  return policy.models?.[target];
}

function getLongContextTarget(
  policy: SmartPolicyConfig,
  target: SmartPolicyTarget,
  tokenCount: number
): SmartPolicyTarget | undefined {
  const threshold = policy.longContextThreshold ?? 32000;
  if (tokenCount < threshold) return undefined;
  if (target !== "conversation" && target !== "cheap") return undefined;
  return policy.longContextTo || "task";
}
