import { LRUCache } from "lru-cache";
import { SmartRisk, SmartSessionState, SmartStage } from "./types";

const DEFAULT_SESSION_ID = "default";

export interface SmartSessionTurnInput {
  stage: SmartStage;
  risk: SmartRisk;
  errorHash?: string;
  failureDetected?: boolean;
  signals?: string[];
  riskReasons?: string[];
}

export interface SmartSessionDecisionInput extends SmartSessionTurnInput {
  selectedModel: string;
  reason: string;
}

export class SmartSessionStore {
  private readonly cache = new LRUCache<string, SmartSessionState>({
    max: 1000,
  });

  get(sessionId?: string): SmartSessionState {
    const id = sessionId || DEFAULT_SESSION_ID;
    const existing = this.cache.get(id);
    if (existing) {
      return existing;
    }

    const created: SmartSessionState = {
      sessionId: id,
      stage: "intent",
      risk: "low",
      attemptCount: 0,
      sameErrorCount: 0,
      lastSignals: [],
      riskReasons: [],
      modelsUsed: [],
      stageCounts: {},
      turnCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.cache.set(id, created);
    return created;
  }

  previewTurn(
    sessionId: string | undefined,
    update: SmartSessionTurnInput
  ): SmartSessionState {
    const state = this.get(sessionId);
    return this.applyTurnUpdate(state, update);
  }

  recordDecision(
    sessionId: string | undefined,
    update: SmartSessionDecisionInput
  ): SmartSessionState {
    const state = this.get(sessionId);
    const next = this.applyTurnUpdate(state, update);
    const committed: SmartSessionState = {
      ...next,
      lastModel: update.selectedModel,
      lastReason: update.reason,
      modelsUsed: [...state.modelsUsed, update.selectedModel].slice(-20),
      updatedAt: Date.now(),
    };

    this.cache.set(committed.sessionId, committed);
    return committed;
  }

  private applyTurnUpdate(
    state: SmartSessionState,
    update: SmartSessionTurnInput
  ): SmartSessionState {
    const isRepeatedStage = state.stage === update.stage;
    const isFailureRetryStage = update.stage === "fix" || update.stage === "verify";
    const shouldCountAttempt =
      isRepeatedStage && Boolean(update.failureDetected || isFailureRetryStage);
    const sameError =
      update.errorHash &&
      state.lastErrorHash &&
      update.errorHash === state.lastErrorHash;
    const stageCounts = {
      ...state.stageCounts,
      [update.stage]: (state.stageCounts[update.stage] || 0) + 1,
    };

    return {
      ...state,
      previousStage: state.stage,
      stage: update.stage,
      risk: update.risk,
      attemptCount: shouldCountAttempt ? state.attemptCount + 1 : 0,
      sameErrorCount: sameError ? state.sameErrorCount + 1 : 0,
      lastErrorHash: update.errorHash || state.lastErrorHash,
      lastSignals: update.signals || [],
      riskReasons: update.riskReasons || [],
      stageCounts,
      turnCount: state.turnCount + 1,
      updatedAt: Date.now(),
    };
  }
}

export const smartSessionStore = new SmartSessionStore();
