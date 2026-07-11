import { createHash } from "crypto";
import {
  SmartSessionState,
  SmartStage,
  SmartTaskAnalyzer,
  TaskAnalysisEvidence,
  TaskAnalysis,
} from "./types";

type StageScores = Record<SmartStage, number>;

interface RequestSignals {
  fullText: string;
  lastUserText: string;
  toolUseText: string;
  toolResultText: string;
  toolNames: string[];
  hasImageInput: boolean;
}

const STAGES: SmartStage[] = [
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

const STAGE_PRIORITY: SmartStage[] = [
  "vision",
  "fix",
  "review",
  "plan",
  "test_generation",
  "implement",
  "verify",
  "explain",
  "intent",
  "done",
];

const PROMPT_PATTERNS: Array<{
  stage: SmartStage;
  signal: string;
  patterns: RegExp[];
}> = [
  {
    stage: "vision",
    signal: "visual_prompt",
    patterns: [
      /\b(image|screenshot|screen shot|mockup|figma|wireframe|visual|ui screenshot|picture|photo|diagram)\b/i,
      /\b(match|compare|inspect|fix|implement)\b.*\b(screenshot|mockup|figma|visual|image|ui)\b/i,
      /\b(button|layout|text|canvas|screen)\b.*\b(overlap|misaligned|cropped|blank|visual)\b/i,
    ],
  },
  {
    stage: "review",
    signal: "review_prompt",
    patterns: [
      /\b(code|pr|security|architecture)\s+review\b/i,
      /\bfinal\s+(review|check|validation)\b/i,
      /\baudit\b/i,
      /\binspect\b.*\b(risk|bug|issue|security)\b/i,
    ],
  },
  {
    stage: "fix",
    signal: "fix_prompt",
    patterns: [
      /\bfix(e[sd])?\b/i,
      /\bfailing\b/i,
      /\bdebug\b/i,
      /\berror\b/i,
      /\bstack trace\b/i,
      /\bexception\b/i,
      /\bregression\b/i,
    ],
  },
  {
    stage: "test_generation",
    signal: "test_generation_prompt",
    patterns: [
      /\b(write|add|create|generate)\b.*\b(test|tests|pytest|unit tests|integration tests)\b/i,
      /\b(test|tests|pytest|unit tests|integration tests)\b.*\b(for|cover)\b/i,
    ],
  },
  {
    stage: "verify",
    signal: "verify_prompt",
    patterns: [
      /\brun\b.*\b(test|tests|lint|type-?check|build)\b/i,
      /\b(test|tests|testing)\b/i,
      /\blint\b/i,
      /\btype-?check\b/i,
      /\bbuild\b/i,
      /\bverify\b/i,
    ],
  },
  {
    stage: "plan",
    signal: "planning_prompt",
    patterns: [
      /\bplan\b/i,
      /\bdesign\b/i,
      /\barchitecture\b/i,
      /\bapproach\b/i,
      /\btask breakdown\b/i,
      /\bstrategy\b/i,
    ],
  },
  {
    stage: "implement",
    signal: "implementation_prompt",
    patterns: [
      /\bimplement\b/i,
      /\bmodify\b/i,
      /\bedit\b/i,
      /\bcreate\b.*\b(file|component|module|endpoint|api|schema|hook|route|table|tables|test|tests)\b/i,
      /\bgenerate\b.*\b(test|tests|pytest|unit tests|integration tests)\b/i,
      /\bwrite\b.*\b(code|function|test|tests|component|module|endpoint|api|schema|sql|query|queries)\b/i,
      /\brefactor\b/i,
      /\badd\b.*\b(feature|function|component|test|tests|endpoint|hook|route|api)\b/i,
    ],
  },
  {
    stage: "explain",
    signal: "explain_prompt",
    patterns: [
      /\bhelp me understand\b/i,
      /\bexplain\b/i,
      /\bwhat is\b/i,
      /\bhow does\b/i,
      /\bclarify\b/i,
    ],
  },
];

const IMPLEMENT_TOOL_NAMES = new Set([
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
]);

const READ_TOOL_NAMES = new Set(["Read", "Grep", "Glob", "LS"]);

export function analyzeTask(req: any, session: SmartSessionState): TaskAnalysis {
  const requestSignals = collectRequestSignals(req);
  const scores = createScores();
  const signals: string[] = [];

  if (requestSignals.hasImageInput) {
    addScore(scores, signals, "vision", 10, "image_input");
  }

  if (req.body?.thinking) {
    addScore(scores, signals, "plan", 6, "thinking_request");
  }

  scorePromptText(scores, signals, requestSignals.lastUserText, 3);
  scorePromptText(scores, signals, requestSignals.fullText, 1);
  scoreToolUse(scores, signals, requestSignals);
  scoreToolResults(scores, signals, requestSignals, session);
  scoreSessionContinuity(scores, signals, requestSignals, session);

  const stage = selectStage(scores);
  const score = scores[stage];
  const scoreSummary = summarizeScores(scores, stage);
  const evidence = collectEvidence(requestSignals, unique(signals));

  if (score <= 0) {
    signals.push("default_intent");
    const errorHash = detectErrorHash(requestSignals.toolResultText || requestSignals.fullText);
    const finalSignals = unique(signals);
    return {
      stage: "intent",
      confidence: 0.5,
      signals: finalSignals,
      errorHash,
      failureDetected: Boolean(errorHash),
      analyzer: "rules",
      scores,
      scoreMargin: scoreSummary.scoreMargin,
      runnerUpStage: scoreSummary.runnerUpStage,
      ambiguous: true,
      evidence: collectEvidence(requestSignals, finalSignals),
    };
  }

  const errorHash = detectErrorHash(requestSignals.toolResultText || requestSignals.fullText);
  const finalSignals = unique(signals);
  const confidence = scoreToConfidence(score, scoreSummary.scoreMargin, evidence);
  return {
    stage,
    confidence,
    signals: finalSignals,
    errorHash,
    failureDetected: Boolean(errorHash) || finalSignals.some(isFailureSignal),
    analyzer: "rules",
    scores,
    scoreMargin: scoreSummary.scoreMargin,
    runnerUpStage: scoreSummary.runnerUpStage,
    ambiguous: isAmbiguousAnalysis(stage, confidence, scoreSummary.scoreMargin, evidence),
    evidence,
  };
}

export const rulesTaskAnalyzer: SmartTaskAnalyzer = {
  name: "rules",
  analyze({ req, session }) {
    return analyzeTask(req, session);
  },
};

export function collectRequestText(req: any): string {
  return collectRequestSignals(req).fullText;
}

function scorePromptText(
  scores: StageScores,
  signals: string[],
  text: string,
  weight: number
): void {
  if (!text) return;

  for (const candidate of PROMPT_PATTERNS) {
    if (candidate.patterns.some((pattern) => pattern.test(text))) {
      addScore(scores, signals, candidate.stage, weight, candidate.signal);
    }
  }

  if (
    /\b(write|add|create|generate)\b.*\b(test|tests|pytest|unit tests|integration tests)\b/i.test(text)
  ) {
    addScore(scores, signals, "test_generation", weight + 2, "test_generation_prompt");
    scores.verify = Math.max(0, scores.verify - 2);
  }

  if (/\bfix(e[sd])?\b/i.test(text) && /\b(error|failed|failing|failure|exception)\b/i.test(text)) {
    addScore(scores, signals, "fix", weight + 2, "explicit_fix_error_prompt");
    scores.verify = Math.max(0, scores.verify - 2);
  }
}

function scoreToolUse(
  scores: StageScores,
  signals: string[],
  requestSignals: RequestSignals
): void {
  for (const toolName of requestSignals.toolNames) {
    if (IMPLEMENT_TOOL_NAMES.has(toolName)) {
      addScore(scores, signals, "implement", 5, "file_edit_tool_use");
    } else if (READ_TOOL_NAMES.has(toolName)) {
      addScore(scores, signals, "intent", 1, "read_tool_use");
    } else if (toolName === "TodoWrite") {
      addScore(scores, signals, "plan", 2, "todo_tool_use");
    } else if (toolName === "Bash") {
      scoreBashCommand(scores, signals, requestSignals.toolUseText);
    }
  }
}

function scoreBashCommand(
  scores: StageScores,
  signals: string[],
  toolUseText: string
): void {
  if (/\b(test|pytest|vitest|jest|mocha|playwright|lint|tsc|typecheck|build)\b/i.test(toolUseText)) {
    addScore(scores, signals, "verify", 5, "verification_bash_tool_use");
  } else {
    addScore(scores, signals, "implement", 1, "bash_tool_use");
  }
}

function scoreToolResults(
  scores: StageScores,
  signals: string[],
  requestSignals: RequestSignals,
  session: SmartSessionState
): void {
  const text = requestSignals.toolResultText;
  if (!text) return;

  if (/\b(error|failed|failure|exception|traceback|stderr)\b/i.test(text)) {
    const weight = session.stage === "verify" || session.stage === "implement" ? 5 : 3;
    addScore(scores, signals, "fix", weight, "error_tool_result");
  }

  if (/\b(pass(ed)?|success|0 failed|all tests passed|build completed)\b/i.test(text)) {
    addScore(scores, signals, "verify", 3, "successful_verification_result");
  }
}

function scoreSessionContinuity(
  scores: StageScores,
  signals: string[],
  requestSignals: RequestSignals,
  session: SmartSessionState
): void {
  const text = requestSignals.lastUserText || requestSignals.fullText;
  if (session.stage === "verify" && /\b(failed|error|fix|again)\b/i.test(text)) {
    addScore(scores, signals, "fix", 4, "previous_verify_failed");
  }

  if (session.stage === "plan" && /\b(implement|do it|start|build it|make it)\b/i.test(text)) {
    addScore(scores, signals, "implement", 3, "plan_to_implementation_transition");
  }

  if (session.stage === "implement" && /\b(run|test|verify|check)\b/i.test(text)) {
    addScore(scores, signals, "verify", 2, "implementation_to_verify_transition");
  }
}

function collectRequestSignals(req: any): RequestSignals {
  const fullParts: string[] = [];
  const toolUseParts: string[] = [];
  const toolResultParts: string[] = [];
  const toolNames: string[] = [];
  let hasImageInput = false;

  appendValue(fullParts, req.body?.system);
  appendValue(fullParts, req.body?.tools);

  const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
  let lastUserText = "";
  for (const message of messages) {
    const messageParts: string[] = [];
    appendMessageContent(messageParts, message?.content, {
      toolUseParts,
      toolResultParts,
      toolNames,
      markImageInput: () => {
        hasImageInput = true;
      },
    });
    const messageText = messageParts.join("\n");
    if (messageText) fullParts.push(messageText);
    if (message?.role === "user" && messageText) {
      lastUserText = messageText;
    }
  }

  return {
    fullText: fullParts.join("\n").slice(-120000),
    lastUserText,
    toolUseText: toolUseParts.join("\n").slice(-40000),
    toolResultText: toolResultParts.join("\n").slice(-40000),
    toolNames: unique(toolNames),
    hasImageInput,
  };
}

function appendMessageContent(
  parts: string[],
  value: any,
  toolSignals: {
    toolUseParts: string[];
    toolResultParts: string[];
    toolNames: string[];
    markImageInput: () => void;
  }
): void {
  if (!value) return;
  if (typeof value === "string") {
    parts.push(value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => appendMessageContent(parts, item, toolSignals));
    return;
  }
  if (typeof value !== "object") return;

  if (isImageContent(value)) {
    parts.push("[image_input]");
    toolSignals.markImageInput();
    return;
  }

  if (value.type === "tool_use") {
    if (typeof value.name === "string") {
      parts.push(value.name);
      toolSignals.toolNames.push(value.name);
    }
    const input = stringifyForSignal(value.input);
    if (input) {
      parts.push(input);
      toolSignals.toolUseParts.push(input);
    }
    return;
  }

  if (value.type === "tool_result") {
    const resultParts: string[] = [];
    appendValue(resultParts, value.content);
    const result = resultParts.join("\n");
    if (result) {
      parts.push(result);
      toolSignals.toolResultParts.push(result);
    }
    return;
  }

  appendValue(parts, value);
}

function isImageContent(value: any): boolean {
  const type = String(value?.type || "").toLowerCase();
  if (["image", "image_url", "input_image"].includes(type)) return true;
  if (type === "source" && String(value?.media_type || "").startsWith("image/")) {
    return true;
  }
  if (value?.source && String(value.source?.media_type || "").startsWith("image/")) {
    return true;
  }
  if (value?.image_url || value?.image) return true;
  return false;
}

function appendValue(parts: string[], value: any): void {
  if (!value) return;
  if (typeof value === "string") {
    parts.push(value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => appendValue(parts, item));
    return;
  }
  if (typeof value === "object") {
    if (typeof value.text === "string") parts.push(value.text);
    if (typeof value.content === "string") parts.push(value.content);
    if (Array.isArray(value.content)) appendValue(parts, value.content);
    if (typeof value.name === "string") parts.push(value.name);
    if (typeof value.description === "string") parts.push(value.description);
    const input = stringifyForSignal(value.input);
    if (input) parts.push(input);
  }
}

function stringifyForSignal(value: any): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function detectErrorHash(text: string): string | undefined {
  const errorLines = text
    .split(/\r?\n/)
    .filter((line) => /\b(error|failed|exception|traceback|stderr)\b/i.test(line))
    .map((line) => line.trim().replace(/\d+/g, "#"))
    .filter(Boolean)
    .slice(-20);

  if (errorLines.length === 0) {
    return undefined;
  }

  return createHash("sha256").update(errorLines.join("\n")).digest("hex");
}

function createScores(): StageScores {
  return STAGES.reduce((scores, stage) => {
    scores[stage] = 0;
    return scores;
  }, {} as StageScores);
}

function addScore(
  scores: StageScores,
  signals: string[],
  stage: SmartStage,
  score: number,
  signal: string
): void {
  scores[stage] += score;
  signals.push(signal);
}

function selectStage(scores: StageScores): SmartStage {
  let selected: SmartStage = "intent";
  let selectedScore = scores.intent;

  for (const stage of STAGE_PRIORITY) {
    if (scores[stage] > selectedScore) {
      selected = stage;
      selectedScore = scores[stage];
    }
  }

  return selected;
}

function summarizeScores(
  scores: StageScores,
  selectedStage: SmartStage
): { runnerUpStage: SmartStage; scoreMargin: number } {
  const sorted = [...STAGES].sort((a, b) => scores[b] - scores[a]);
  const runnerUpStage = sorted.find((stage) => stage !== selectedStage) || "intent";
  return {
    runnerUpStage,
    scoreMargin: scores[selectedStage] - scores[runnerUpStage],
  };
}

function scoreToConfidence(
  score: number,
  scoreMargin: number,
  evidence: TaskAnalysisEvidence
): number {
  let confidence = 0.45 + score * 0.06 + scoreMargin * 0.08;

  if (scoreMargin <= 1) confidence -= 0.2;
  if (evidence.hasConflictingSignals) confidence -= 0.15;
  if (evidence.hasImplementationScaffold) confidence += 0.1;
  if (evidence.hasRealFailureEvidence) confidence += 0.08;

  return Math.max(0.35, Math.min(0.95, confidence));
}

function collectEvidence(
  requestSignals: RequestSignals,
  signals: string[]
): TaskAnalysisEvidence {
  const hasRealFailureEvidence = signals.some((signal) =>
    ["error_tool_result", "previous_verify_failed"].includes(signal)
  );
  const hasPromptFailureWords = signals.some((signal) =>
    ["fix_prompt", "explicit_fix_error_prompt"].includes(signal)
  );
  const hasImplementationScaffold =
    /\bwrite\s+self-contained\s+code\b/i.test(requestSignals.fullText) ||
    /\bstarting\s+with\b/i.test(requestSignals.fullText) ||
    /```[\s\S]{0,1200}\bdef\s+\w+\s*\(/i.test(requestSignals.fullText) ||
    /```[\s\S]{0,1200}\bfunction\s+\w+\s*\(/i.test(requestSignals.fullText);
  const hasConflictingSignals =
    signals.some((signal) => signal.includes("implementation")) &&
    signals.some((signal) =>
      ["fix_prompt", "explicit_fix_error_prompt", "error_tool_result"].includes(signal)
    );
  const hasVisualUiPrompt = signals.includes("visual_prompt");

  return {
    hasRealFailureEvidence,
    hasPromptFailureWords,
    hasImplementationScaffold,
    hasConflictingSignals,
    hasImageInput: requestSignals.hasImageInput,
    hasVisualUiPrompt,
    promptLength: requestSignals.fullText.length,
    toolResultLength: requestSignals.toolResultText.length,
  };
}

function isAmbiguousAnalysis(
  stage: SmartStage,
  confidence: number,
  scoreMargin: number,
  evidence: TaskAnalysisEvidence
): boolean {
  if (confidence < 0.75) return true;
  if (scoreMargin <= 1) return true;
  if (evidence.hasConflictingSignals) return true;
  if (evidence.promptLength && evidence.promptLength > 4000) return true;
  if (stage === "fix" && !evidence.hasRealFailureEvidence) return true;
  return false;
}

function unique<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}

function isFailureSignal(signal: string): boolean {
  return [
    "fix_prompt",
    "explicit_fix_error_prompt",
    "error_tool_result",
    "previous_verify_failed",
  ].includes(signal);
}
