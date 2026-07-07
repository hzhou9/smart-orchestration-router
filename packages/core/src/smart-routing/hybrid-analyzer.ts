import { analyzeTask, collectRequestText } from "./task-analyzer";
import { classifyTaskWithLlm } from "./llm-classifier";
import {
  SmartAnalyzerConfig,
  SmartTaskAnalyzer,
  TaskAnalysis,
  TaskClassifierResult,
} from "./types";

export const hybridTaskAnalyzer: SmartTaskAnalyzer = {
  name: "hybrid",
  async analyze({ req, session, config }) {
    const rulesAnalysis = analyzeTask(req, session);
    const analyzerConfig = config.analyzer || {};

    if (!shouldUseClassifier(rulesAnalysis, analyzerConfig)) {
      return {
        ...rulesAnalysis,
        analyzer: "hybrid:rules",
      };
    }

    try {
      const classifier = await classifyTaskWithLlm({
        req,
        session,
        config,
        rulesAnalysis,
        requestText: collectRequestText(req),
      });

      if (!isUsableClassifierResult(classifier)) {
        return fallbackToRules(rulesAnalysis, classifier);
      }

      return {
        ...rulesAnalysis,
        stage: classifier.stage!,
        confidence: classifier.confidence ?? rulesAnalysis.confidence,
        signals: mergeSignals(rulesAnalysis.signals, [
          "llm_classifier",
          classifier.stage !== rulesAnalysis.stage
            ? `llm_stage_override:${rulesAnalysis.stage}_to_${classifier.stage}`
            : "llm_stage_confirmed",
          ...(classifier.signals || []),
        ]),
        failureDetected:
          classifier.stage === "fix" ? rulesAnalysis.failureDetected : rulesAnalysis.failureDetected,
        analyzer: "hybrid:llm",
        ambiguous: false,
        classifier,
      };
    } catch (error) {
      const fallback = analyzerConfig.fallbackOnError !== false;
      if (!fallback) {
        throw error;
      }
      return fallbackToRules(rulesAnalysis, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
};

function shouldUseClassifier(
  rulesAnalysis: TaskAnalysis,
  analyzerConfig: SmartAnalyzerConfig
): boolean {
  const minConfidence =
    typeof analyzerConfig.minRuleConfidence === "number"
      ? analyzerConfig.minRuleConfidence
      : typeof analyzerConfig.minConfidence === "number"
        ? analyzerConfig.minConfidence
        : 0.75;
  const onlyWhenAmbiguous = analyzerConfig.onlyWhenAmbiguous !== false;

  if (!onlyWhenAmbiguous) return true;
  if (rulesAnalysis.ambiguous) return true;
  return rulesAnalysis.confidence < minConfidence;
}

function isUsableClassifierResult(result: TaskClassifierResult): boolean {
  return Boolean(result.stage && !result.error);
}

function fallbackToRules(
  rulesAnalysis: TaskAnalysis,
  classifier: TaskClassifierResult
): TaskAnalysis {
  return {
    ...rulesAnalysis,
    analyzer: "hybrid:fallback",
    signals: mergeSignals(rulesAnalysis.signals, [
      "llm_classifier_fallback",
      classifier.error ? `llm_classifier_error:${classifier.error}` : undefined,
    ]),
    classifier,
  };
}

function mergeSignals(
  baseSignals: string[],
  newSignals: Array<string | undefined>
): string[] {
  return Array.from(new Set([...baseSignals, ...newSignals.filter(Boolean) as string[]]));
}
