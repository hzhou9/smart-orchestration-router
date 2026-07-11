import {
  SmartPolicyConfig,
  SmartPolicyTarget,
  SmartRisk,
  SmartSessionState,
} from "./types";

export interface EscalationInput {
  baseTarget: SmartPolicyTarget;
  risk: SmartRisk;
  sessionState: SmartSessionState;
  policy: SmartPolicyConfig;
}

export interface EscalationDecision {
  target: SmartPolicyTarget;
  reason: string;
  escalated: boolean;
}

export function applyEscalation(input: EscalationInput): EscalationDecision | undefined {
  const escalation = input.policy.escalation || {};
  const retryThreshold = escalation.retryThreshold ?? 2;
  const sameErrorThreshold = escalation.sameErrorThreshold ?? 2;

  if (input.risk === "high") {
    if (input.baseTarget === "vision" && input.policy.premiumSupportsVision !== true) {
      return {
        target: "vision",
        reason: "high-risk vision request kept on vision target because premium vision is not configured",
        escalated: false,
      };
    }

    const target =
      escalation.highRiskTo ||
      input.policy.risk?.high ||
      "premium";
    return {
      target,
      reason: `high risk routed to ${formatTarget(target)}`,
      escalated: true,
    };
  }

  if (input.sessionState.sameErrorCount >= sameErrorThreshold) {
    const target = escalation.sameErrorTo || "premium";
    return {
      target,
      reason: `same error threshold ${sameErrorThreshold} routed to ${formatTarget(target)}`,
      escalated: true,
    };
  }

  if (input.sessionState.attemptCount >= retryThreshold) {
    const target = escalateTarget(input.baseTarget, input.policy);
    return {
      target,
      reason: `retry threshold ${retryThreshold} routed to ${formatTarget(target)}`,
      escalated: target !== input.baseTarget,
    };
  }

  return undefined;
}

function escalateTarget(
  target: SmartPolicyTarget,
  policy: SmartPolicyConfig
): SmartPolicyTarget {
  const chain = policy.escalation?.retryEscalation;
  if (Array.isArray(chain) && chain.length > 0) {
    const targetIndex = chain.indexOf(target);
    if (targetIndex >= 0 && targetIndex < chain.length - 1) {
      return chain[targetIndex + 1];
    }
  }

  if (target === "conversation") return "task";
  if (target === "cheap") return "task";
  if (target === "task") return "premium";
  if (target === "execution") return "premium";
  if (target === "vision") {
    return policy.premiumSupportsVision === true ? "premium" : "vision";
  }
  return "premium";
}

function formatTarget(target: SmartPolicyTarget): string {
  return target;
}
