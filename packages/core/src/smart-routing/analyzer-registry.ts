import {
  SmartRouterConfig,
  SmartSessionState,
  SmartTaskAnalyzer,
  TaskAnalysis,
} from "./types";
import { rulesTaskAnalyzer } from "./task-analyzer";
import { hybridTaskAnalyzer } from "./hybrid-analyzer";

const analyzers = new Map<string, SmartTaskAnalyzer>();

registerSmartTaskAnalyzer(rulesTaskAnalyzer);
registerSmartTaskAnalyzer(hybridTaskAnalyzer);

export function registerSmartTaskAnalyzer(analyzer: SmartTaskAnalyzer): void {
  analyzers.set(analyzer.name, analyzer);
}

export function getSmartTaskAnalyzer(name?: string): SmartTaskAnalyzer {
  return analyzers.get(name || "rules") || rulesTaskAnalyzer;
}

export async function analyzeSmartTask(
  req: any,
  session: SmartSessionState,
  config: SmartRouterConfig
): Promise<TaskAnalysis> {
  const configuredType = config.analyzer?.type || "rules";
  const analyzer = getSmartTaskAnalyzer(configuredType);
  const result = await analyzer.analyze({ req, session, config });
  return {
    ...result,
    analyzer: result.analyzer || analyzer.name,
  };
}

export function listSmartTaskAnalyzers(): string[] {
  return [...analyzers.keys()].sort();
}
