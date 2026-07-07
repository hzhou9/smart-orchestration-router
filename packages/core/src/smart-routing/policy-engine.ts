import {
  SmartModelTier,
  SmartPolicyConfig,
  SmartPolicyDecision,
  SmartPolicyInput,
  SmartPolicyTarget,
  SmartRisk,
  SmartStage,
} from "./types";
import { applyEscalation } from "./escalation-engine";

const SMART_MODEL_TIERS: SmartModelTier[] = ["cheap", "execution", "premium"];

const DEFAULT_STAGE_TARGETS: Record<SmartStage, SmartPolicyTarget> = {
  intent: "premium",
  plan: "premium",
  implement: "execution",
  test_generation: "execution",
  verify: "cheap",
  fix: "cheap",
  review: "premium",
  done: "cheap",
};

const BUILT_IN_POLICIES: Record<string, SmartPolicyConfig> = {
  cheap: {
    stages: {
      intent: "execution",
      plan: "execution",
      implement: "cheap",
      test_generation: "execution",
      verify: "cheap",
      fix: "cheap",
      review: "premium",
      done: "cheap",
    },
  },
  balanced: {
    stages: DEFAULT_STAGE_TARGETS,
  },
  premium: {
    stages: {
      intent: "premium",
      plan: "premium",
      implement: "premium",
      test_generation: "premium",
      verify: "execution",
      fix: "premium",
      review: "premium",
      done: "execution",
    },
  },
};

export function selectSmartRoute(input: SmartPolicyInput): SmartPolicyDecision | undefined {
  const policy = mergePolicy(input.policyName, input.config.policies?.[input.policyName]);

  let target = getStageTarget(policy, input.analysis.stage);
  let reason = `stage ${input.analysis.stage} mapped to ${formatTarget(target)}`;
  let escalated = false;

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
    const route = policy.models?.[target];
    return route ? { route, tier: target } : undefined;
  }

  return undefined;
}

function inferTierForDirectRoute(
  route: string,
  policy: SmartPolicyConfig
): SmartModelTier {
  for (const tier of SMART_MODEL_TIERS) {
    if (policy.models?.[tier] === route) {
      return tier;
    }
  }
  return "premium";
}

function isPolicyTarget(value: any): value is SmartPolicyTarget {
  return typeof value === "string" && value.length > 0;
}

function isModelTier(value: SmartPolicyTarget): value is SmartModelTier {
  return value === "cheap" || value === "execution" || value === "premium";
}

function isModelRoute(value: SmartPolicyTarget): boolean {
  return typeof value === "string" && value.includes(",");
}

function formatTarget(target: SmartPolicyTarget): string {
  return target;
}
