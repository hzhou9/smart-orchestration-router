import { LRUCache } from "lru-cache";
import { SmartRoutingDecisionRecord } from "./types";

const DEFAULT_HISTORY_LIMIT = 500;

class SmartRoutingDecisionHistory {
  private readonly cache = new LRUCache<string, SmartRoutingDecisionRecord>({
    max: DEFAULT_HISTORY_LIMIT,
  });

  add(record: Omit<SmartRoutingDecisionRecord, "id" | "timestamp">): SmartRoutingDecisionRecord {
    const stored: SmartRoutingDecisionRecord = {
      ...record,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      timestamp: Date.now(),
    };
    this.cache.set(stored.id, stored);
    return stored;
  }

  list(options: { sessionId?: string; limit?: number } = {}): SmartRoutingDecisionRecord[] {
    const limit = Math.max(1, Math.min(options.limit || 100, DEFAULT_HISTORY_LIMIT));
    const records = Array.from(this.cache.values())
      .filter((record) => !options.sessionId || record.sessionId === options.sessionId)
      .sort((a, b) => b.timestamp - a.timestamp);
    return records.slice(0, limit);
  }

  sessions(): Array<{
    sessionId: string;
    lastDecisionAt: number;
    turnCount: number;
    lastStage: string;
    lastRisk: string;
    lastSelectedModel: string;
    escalationCount: number;
  }> {
    const sessionMap = new Map<string, {
      sessionId: string;
      lastDecisionAt: number;
      turnCount: number;
      lastStage: string;
      lastRisk: string;
      lastSelectedModel: string;
      escalationCount: number;
    }>();

    for (const record of this.cache.values()) {
      const existing = sessionMap.get(record.sessionId);
      if (!existing || record.timestamp > existing.lastDecisionAt) {
        sessionMap.set(record.sessionId, {
          sessionId: record.sessionId,
          lastDecisionAt: record.timestamp,
          turnCount: record.turnCount,
          lastStage: record.stage,
          lastRisk: record.risk,
          lastSelectedModel: record.selectedModel,
          escalationCount: (existing?.escalationCount || 0) + (record.escalation ? 1 : 0),
        });
      } else if (record.escalation) {
        existing.escalationCount += 1;
      }
    }

    return Array.from(sessionMap.values()).sort(
      (a, b) => b.lastDecisionAt - a.lastDecisionAt
    );
  }

  clear(): void {
    this.cache.clear();
  }
}

export const smartRoutingDecisionHistory = new SmartRoutingDecisionHistory();
