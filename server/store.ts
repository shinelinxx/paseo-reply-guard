import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  agentGuardStatusSchema,
  emptyGuardStatus,
  type AgentGuardStatus,
} from "../shared/contracts";

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const persistedRecordSchema = agentGuardStatusSchema.extend({
  lastUserMessageAt: z.string().nullable().default(null),
  llmVerdict: z.enum(["needs_reply", "not_needed"]).nullable().default(null),
  unreadMode: z.enum(["daemon", "board"]).nullable().default(null),
});

export type GuardRecord = z.infer<typeof persistedRecordSchema>;

const storeFileSchema = z.record(z.string(), persistedRecordSchema);

function resolveDataDir(): string {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "plugin-data", "reply-guard");
}

export function toPublicStatus(record: GuardRecord | undefined, agentId: string): AgentGuardStatus {
  if (!record) return emptyGuardStatus(agentId);
  return {
    agentId: record.agentId,
    title: record.title,
    state: record.state,
    reason: record.reason,
    category: record.category,
    recallCount: record.recallCount ?? 0,
    turnFinishedAt: record.turnFinishedAt,
    readAt: record.readAt,
    checkedAt: record.checkedAt,
    reopenedAt: record.reopenedAt,
    snoozeUntil: record.snoozeUntil,
    updatedAt: record.updatedAt,
  };
}

export class GuardStore {
  private records = new Map<string, GuardRecord>();
  private listeners = new Map<string, Set<(status: AgentGuardStatus) => void>>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly filePath: string;

  constructor() {
    const dir = resolveDataDir();
    mkdirSync(dir, { recursive: true });
    this.filePath = join(dir, "state.json");
    this.load();
  }

  private load(): void {
    try {
      const raw = readFileSync(this.filePath, "utf8");
      const parsed = storeFileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return;
      const cutoff = Date.now() - RETENTION_MS;
      for (const [id, rec] of Object.entries(parsed.data)) {
        const ts = rec.updatedAt ?? rec.turnFinishedAt ?? 0;
        if (ts > 0 && ts < cutoff) continue;
        // Recover cleanly if daemon restarted mid-classification.
        const recovered: GuardRecord =
          rec.state === "checking"
            ? { ...rec, state: "watching", updatedAt: Date.now() }
            : rec;
        this.records.set(id, recovered);
      }
    } catch {
      // First run or unreadable file; start clean.
    }
  }

  get(agentId: string): GuardRecord | undefined {
    return this.records.get(agentId);
  }

  getPublic(agentId: string): AgentGuardStatus {
    return toPublicStatus(this.records.get(agentId), agentId);
  }

  listAll(): GuardRecord[] {
    return [...this.records.values()].sort(
      (a, b) => (b.updatedAt ?? b.turnFinishedAt ?? 0) - (a.updatedAt ?? a.turnFinishedAt ?? 0),
    );
  }

  set(record: GuardRecord): void {
    this.records.set(record.agentId, record);
    this.pruneExpired();
    this.scheduleSave();
    this.notify(record.agentId);
  }

  delete(agentId: string): void {
    if (!this.records.delete(agentId)) return;
    this.scheduleSave();
    this.notify(agentId);
  }

  subscribe(agentId: string, listener: (status: AgentGuardStatus) => void): () => void {
    let set = this.listeners.get(agentId);
    if (!set) {
      set = new Set();
      this.listeners.set(agentId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(agentId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(agentId);
    };
  }

  private notify(agentId: string): void {
    const set = this.listeners.get(agentId);
    if (!set || set.size === 0) return;
    const status = this.getPublic(agentId);
    for (const listener of [...set]) {
      try {
        listener(status);
      } catch {
        // Ignore subscriber errors.
      }
    }
  }

  private pruneExpired(): void {
    const cutoff = Date.now() - RETENTION_MS;
    for (const [id, rec] of this.records) {
      const ts = rec.updatedAt ?? rec.turnFinishedAt ?? 0;
      if (ts > 0 && ts < cutoff) {
        this.records.delete(id);
      }
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 300);
  }

  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      const obj: Record<string, GuardRecord> = {};
      for (const [id, rec] of this.records) {
        obj[id] = rec;
      }
      const tmp = `${this.filePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
      renameSync(tmp, this.filePath);
    } catch (error) {
      console.error(
        `[reply-guard] failed to save state: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
