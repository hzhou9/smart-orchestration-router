export type SmartStage =
  | "intent"
  | "explain"
  | "plan"
  | "implement"
  | "test_generation"
  | "verify"
  | "fix"
  | "review"
  | "vision"
  | "done";

export type SmartRisk = "low" | "medium" | "high";

export type SmartModelTarget =
  | "premium"
  | "task"
  | "vision"
  | "conversation"
  | "execution"
  | "cheap";

export type SmartModelTier = SmartModelTarget;

export type SmartPolicyTarget = SmartModelTarget | string;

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
  analyzer?: string;
  scores?: Partial<Record<SmartStage, number>>;
  scoreMargin?: number;
  runnerUpStage?: SmartStage;
  ambiguous?: boolean;
  evidence?: TaskAnalysisEvidence;
  classifier?: TaskClassifierResult;
}

export interface TaskAnalysisEvidence {
  hasRealFailureEvidence?: boolean;
  hasPromptFailureWords?: boolean;
  hasImplementationScaffold?: boolean;
  hasConflictingSignals?: boolean;
  hasImageInput?: boolean;
  hasVisualUiPrompt?: boolean;
  promptLength?: number;
  toolResultLength?: number;
}

export interface TaskClassifierResult {
  model?: string;
  stage?: SmartStage;
  confidence?: number;
  signals?: string[];
  reason?: string;
  error?: string;
  raw?: string;
}

export interface RiskAnalysis {
  risk: SmartRisk;
  reasons: string[];
}

export interface SmartRouterConfig {
  enabled?: boolean;
  defaultPolicy?: string;
  analyzer?: SmartAnalyzerConfig;
  policies?: Record<string, SmartPolicyConfig>;
}

export interface SmartAnalyzerConfig {
  type?: string;
  fallbackType?: string;
  minConfidence?: number;
  onlyWhenAmbiguous?: boolean;
  [key: string]: any;
}

export interface SmartTaskAnalyzerInput {
  req: any;
  session: SmartSessionState;
  config: SmartRouterConfig;
}

export interface SmartTaskAnalyzer {
  name: string;
  analyze(input: SmartTaskAnalyzerInput): TaskAnalysis | Promise<TaskAnalysis>;
}

export interface SmartPolicyConfig {
  models?: Partial<Record<SmartModelTarget, string>>;
  stages?: Partial<Record<SmartStage, SmartPolicyTarget>>;
  risk?: Partial<Record<SmartRisk, SmartPolicyTarget>>;
  longContextThreshold?: number;
  longContextTo?: SmartPolicyTarget;
  premiumSupportsVision?: boolean;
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
  analyzer?: string;
  classifier?: TaskClassifierResult;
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
  candidateModels: Partial<Record<SmartModelTarget, string>>;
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
  analyzer?: string;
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
