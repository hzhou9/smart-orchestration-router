export type SmartStage =
  | "intent"
  | "plan"
  | "implement"
  | "verify"
  | "fix"
  | "review"
  | "done";

export type SmartRisk = "low" | "medium" | "high";

export type SmartModelTier = "premium" | "execution" | "cheap";

export type SmartPolicyTarget = SmartModelTier | string;

export interface SmartSessionState {
  sessionId: string;
  taskId?: string;
  stage: SmartStage;
  previousStage?: SmartStage;
  risk: SmartRisk;
  attemptCount: number;
  sameErrorCount: number;
  lastErrorHash?: string;
  lastModel?: string;
  lastReason?: string;
  lastSignals: string[];
  riskReasons: string[];
  modelsUsed: string[];
  stageCounts: Partial<Record<SmartStage, number>>;
  turnCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface TaskAnalysis {
  stage: SmartStage;
  confidence: number;
  signals: string[];
  errorHash?: string;
  failureDetected: boolean;
}

export interface RiskAnalysis {
  risk: SmartRisk;
  reasons: string[];
}

export interface SmartRouterConfig {
  enabled?: boolean;
  defaultPolicy?: string;
  policies?: Record<string, SmartPolicyConfig>;
}

export interface SmartPolicyConfig {
  models?: Partial<Record<SmartModelTier, string>>;
  stages?: Partial<Record<SmartStage, SmartPolicyTarget>>;
  risk?: Partial<Record<SmartRisk, SmartPolicyTarget>>;
  escalation?: {
    retryThreshold?: number;
    sameErrorThreshold?: number;
    highRiskTo?: SmartPolicyTarget;
    sameErrorTo?: SmartPolicyTarget;
    retryEscalation?: SmartPolicyTarget[];
  };
  [key: string]: any;
}

export interface SmartPolicyInput {
  requestedModel: string;
  policyName: string;
  tokenCount: number;
  analysis: TaskAnalysis;
  risk: RiskAnalysis;
  sessionState: SmartSessionState;
  config: SmartRouterConfig;
}

export interface SmartPolicyDecision {
  route: string;
  tier: SmartModelTier;
  target: SmartPolicyTarget;
  reason: string;
  escalation: boolean;
}

export interface SmartRouteResult {
  model: string;
  stage: SmartStage;
  risk: SmartRisk;
  reason: string;
  signals: string[];
  escalation: boolean;
  session: SmartSessionState;
  policyName: string;
  confidence: number;
  riskReasons: string[];
  requestedModel: string;
  tier: SmartModelTier;
  target: SmartPolicyTarget;
  candidateModels: Partial<Record<SmartModelTier, string>>;
  attemptCount: number;
  sameErrorCount: number;
}

export interface SmartRoutingDecisionRecord {
  id: string;
  timestamp: number;
  sessionId: string;
  turnCount: number;
  policyName: string;
  requestedModel: string;
  selectedModel: string;
  target: SmartPolicyTarget;
  tier: SmartModelTier;
  stage: SmartStage;
  previousStage?: SmartStage;
  confidence: number;
  failureDetected: boolean;
  risk: SmartRisk;
  riskReasons: string[];
  attemptCount: number;
  sameErrorCount: number;
  tokenCount: number;
  reason: string;
  escalation: boolean;
  signals: string[];
  modelsUsed: string[];
}
