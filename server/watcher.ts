import type { PluginHandlerContext, PluginNotifications } from "@getpaseo/plugin/server";
import type { AgentGuardStatus } from "../shared/contracts";
import type { ReplyGuardSettings } from "../shared/settings";
import {
  readBetterPaseoExplicitReads,
  readBetterPaseoExplicitUnreads,
} from "./better-paseo-reads";
import { classifyAgentReplyNeed, HELPER_LABEL_KEY } from "./classifier";
import { hasHostDaemon, markAgentUnreadOnHost } from "./daemon-unread";
import { GuardStore, type GuardRecord } from "./store";

type PaseoApi = PluginHandlerContext["paseo"];

const TICK_INTERVAL_MS = 30_000;
const AUTO_NAMER_HELPER_LABEL = "auto-agent-namer.helper";

interface AgentSnapshotLike {
  id: string;
  workspaceId?: string | null;
  title?: string | null;
  cwd?: string | null;
  status: string;
  background?: boolean;
  archivedAt?: string | null;
  requiresAttention?: boolean;
  lastUserMessageAt?: string | null;
  labels?: Record<string, string>;
}

function isHelperOrExcluded(
  agent: AgentSnapshotLike,
  settings: ReplyGuardSettings,
  isSubagentHint?: boolean,
): boolean {
  if (agent.background) return true;
  if (agent.archivedAt) return true;
  const labels = agent.labels ?? {};
  if (labels[HELPER_LABEL_KEY] === "true") return true;
  if (labels[AUTO_NAMER_HELPER_LABEL] === "true") return true;
  if (settings.skipSubagents && (isSubagentHint || Boolean(labels["paseo.parent-agent-id"]))) {
    return true;
  }
  if (settings.skipImAgents && (labels["im/connection"] || labels["im/conversation"])) {
    return true;
  }
  if (
    settings.skipScheduleAgents &&
    (labels["paseo.schedule-id"] || labels["scheduleId"] || agent.lastUserMessageAt === null)
  ) {
    return true;
  }
  return false;
}

function hasNewerUserPrompt(
  recorded: string | null | undefined,
  current: string | null | undefined,
): boolean {
  if (!current) return false;
  if (!recorded) return true;
  return Date.parse(current) > Date.parse(recorded);
}

export class ReplyGuardWatcher {
  private paseo: PaseoApi | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private inFlightChecks = new Set<string>();
  private disposed = false;

  constructor(
    private readonly store: GuardStore,
    private readonly readSettings: () => Promise<ReplyGuardSettings>,
    private readonly notifications: PluginNotifications,
  ) {}

  attachPaseo(paseo: PaseoApi | undefined): void {
    if (!paseo || this.disposed) return;
    this.paseo = paseo;
    this.ensureTimer();
  }

  private ensureTimer(): void {
    if (this.timer || this.disposed) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, TICK_INTERVAL_MS);
  }

  stop(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.store.flush();
  }

  async onTurnBefore(agentId: string, paseo: PaseoApi): Promise<void> {
    this.attachPaseo(paseo);
    // User sent a new prompt or agent started working again -> previous turn is resolved.
    this.store.delete(agentId);
  }

  async onArchiveAfter(agentId: string): Promise<void> {
    this.store.delete(agentId);
  }

  async onTurnAfter(
    agent: { id: string; background?: boolean; parentAgentId?: string | null },
    outcomeKind: string,
    paseo: PaseoApi,
  ): Promise<void> {
    this.attachPaseo(paseo);
    if (agent.background || outcomeKind !== "completed") return;

    const settings = await this.readSettings();
    if (!settings.enabled) return;

    const refreshed = await paseo.agents.ref(agent.id).refresh().catch(() => null);
    const snap = refreshed?.agent as AgentSnapshotLike | undefined;
    if (!snap) return;
    if (isHelperOrExcluded(snap, settings, Boolean(agent.parentAgentId))) return;

    const now = Date.now();
    const record: GuardRecord = {
      agentId: agent.id,
      title: snap.title ?? null,
      state: snap.requiresAttention === false ? "watching" : "unread",
      reason: null,
      category: null,
      recallCount: 0,
      turnFinishedAt: now,
      readAt: snap.requiresAttention === false ? now : null,
      checkedAt: null,
      reopenedAt: null,
      snoozeUntil: null,
      updatedAt: now,
      lastUserMessageAt: snap.lastUserMessageAt ?? null,
      llmVerdict: null,
      unreadMode: null,
    };
    this.store.set(record);
  }

  async dismiss(
    agentId: string,
    paseo: PaseoApi,
    options?: { reason?: string; source?: "manual" | "tab_close" },
  ): Promise<AgentGuardStatus> {
    this.attachPaseo(paseo);
    const settings = await this.readSettings();
    if (options?.source === "tab_close" && !settings.dismissOnTabClose) {
      return this.store.getPublic(agentId);
    }

    const prev = this.store.get(agentId);
    if (options?.source === "tab_close" && (!prev || prev.state === "dismissed" || prev.state === "not_needed")) {
      return this.store.getPublic(agentId);
    }

    const snap = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent as
      | AgentSnapshotLike
      | undefined;
    const now = Date.now();
    const reason =
      options?.reason?.trim() ||
      (options?.source === "tab_close" ? "已关闭会话标签页，停止召回" : "已手动标为无需回复");

    const record: GuardRecord = {
      agentId,
      title: snap?.title ?? prev?.title ?? null,
      state: "dismissed",
      reason,
      category: options?.source === "tab_close" ? "tab_close" : "manual",
      recallCount: prev?.recallCount ?? 0,
      turnFinishedAt: prev?.turnFinishedAt ?? now,
      readAt: prev?.readAt ?? now,
      checkedAt: prev?.checkedAt ?? null,
      reopenedAt: prev?.reopenedAt ?? null,
      snoozeUntil: null,
      updatedAt: now,
      lastUserMessageAt: snap?.lastUserMessageAt ?? prev?.lastUserMessageAt ?? null,
      llmVerdict: prev?.llmVerdict ?? null,
      unreadMode: null,
    };
    this.store.set(record);
    console.log(`[reply-guard] ${agentId} -> dismissed (${record.category}): ${reason}`);
    return this.store.getPublic(agentId);
  }

  async markUnreadNow(
    agentId: string,
    paseo: PaseoApi,
  ): Promise<{ ok: boolean; error: string | null; status: AgentGuardStatus }> {
    this.attachPaseo(paseo);
    const prev = this.store.get(agentId);
    const snap = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent as
      | AgentSnapshotLike
      | undefined;
    const res = await markAgentUnreadOnHost(agentId, { workspaceId: snap?.workspaceId });
    const now = Date.now();
    if (res.ok) {
      this.store.set({
        agentId,
        title: snap?.title ?? prev?.title ?? null,
        state: "needs_reply",
        reason: prev?.reason ?? "已手动标回未读（推回 Better Paseo 待查看）",
        category: prev?.category ?? "manual",
        recallCount: (prev?.recallCount ?? 0) + 1,
        turnFinishedAt: prev?.turnFinishedAt ?? now,
        readAt: null,
        checkedAt: prev?.checkedAt ?? null,
        reopenedAt: now,
        snoozeUntil: null,
        updatedAt: now,
        lastUserMessageAt: snap?.lastUserMessageAt ?? prev?.lastUserMessageAt ?? null,
        // User explicitly asked to keep unread -> recall again if reopened and forgotten.
        llmVerdict: "needs_reply",
        unreadMode: res.daemonMarked ? "daemon" : "board",
      });
    }
    return { ok: res.ok, error: res.error, status: this.store.getPublic(agentId) };
  }

  async snooze(agentId: string, minutes: number, paseo: PaseoApi): Promise<AgentGuardStatus> {
    this.attachPaseo(paseo);
    const prev = this.store.get(agentId);
    const snap = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent as
      | AgentSnapshotLike
      | undefined;
    const now = Date.now();
    const snoozeUntil = now + minutes * 60_000;
    this.store.set({
      agentId,
      title: snap?.title ?? prev?.title ?? null,
      state: "snoozed",
      reason: `已延后 ${minutes} 分钟，到期自动标回未读`,
      category: prev?.category ?? "manual",
      recallCount: prev?.recallCount ?? 0,
      turnFinishedAt: prev?.turnFinishedAt ?? now,
      readAt: prev?.readAt ?? now,
      checkedAt: prev?.checkedAt ?? null,
      reopenedAt: prev?.reopenedAt ?? null,
      snoozeUntil,
      updatedAt: now,
      lastUserMessageAt: snap?.lastUserMessageAt ?? prev?.lastUserMessageAt ?? null,
      llmVerdict: "needs_reply",
      unreadMode: null,
    });
    return this.store.getPublic(agentId);
  }

  async checkNow(
    agentId: string,
    paseo: PaseoApi,
    autoMarkUnread = true,
  ): Promise<{ ok: boolean; error: string | null; status: AgentGuardStatus }> {
    this.attachPaseo(paseo);
    const settings = await this.readSettings();
    return this.runClassification(agentId, paseo, settings, {
      manual: true,
      autoMarkUnread,
    });
  }

  getStatus(agentId: string): AgentGuardStatus {
    return this.store.getPublic(agentId);
  }

  listTracked(): { items: AgentGuardStatus[]; canMarkUnread: boolean } {
    return {
      items: this.store.listAll().slice(0, 30).map((r) => this.store.getPublic(r.agentId)),
      canMarkUnread: hasHostDaemon(),
    };
  }

  private async tick(): Promise<void> {
    if (this.disposed || this.ticking || !this.paseo) return;
    this.ticking = true;
    try {
      const settings = await this.readSettings();
      const paseo = this.paseo;
      const now = Date.now();
      const records = this.store.listAll();
      if (records.length === 0) return;

      const [explicitReads, explicitUnreads] = await Promise.all([
        settings.respectBetterPaseoMarkRead
          ? readBetterPaseoExplicitReads()
          : Promise.resolve(new Map<string, number>()),
        readBetterPaseoExplicitUnreads(),
      ]);

      for (const rec of records) {
        if (this.disposed) return;

        if (
          settings.respectBetterPaseoMarkRead &&
          (rec.state === "unread" ||
            rec.state === "watching" ||
            rec.state === "needs_reply" ||
            rec.state === "snoozed")
        ) {
          const explicitReadMs = explicitReads.get(rec.agentId);
          const anchorMs = rec.reopenedAt ?? rec.turnFinishedAt ?? 0;
          if (explicitReadMs !== undefined && explicitReadMs >= anchorMs) {
            this.store.set({
              ...rec,
              state: "dismissed",
              reason: "已在 Better Paseo 明确标为已读，停止召回",
              category: "explicit_read",
              snoozeUntil: null,
              updatedAt: now,
            });
            console.log(`[reply-guard] ${rec.agentId} -> dismissed (explicit mark read in Better Paseo)`);
            continue;
          }
        }

        if (rec.state === "snoozed") {
          await this.processSnoozed(rec, paseo, settings, now);
          continue;
        }
        if (!settings.enabled) continue;
        if (rec.state === "unread") {
          await this.processUnread(rec, paseo, now);
        } else if (rec.state === "needs_reply") {
          await this.processNeedsReply(rec, paseo, now, explicitUnreads);
        } else if (rec.state === "watching") {
          await this.processWatching(rec, paseo, settings, now, explicitUnreads);
        }
      }
    } catch (error) {
      console.error(
        `[reply-guard] tick error: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.ticking = false;
    }
  }

  private async refreshAgent(
    paseo: PaseoApi,
    agentId: string,
  ): Promise<AgentSnapshotLike | null> {
    const refreshed = await paseo.agents.ref(agentId).refresh().catch(() => null);
    return (refreshed?.agent as AgentSnapshotLike | undefined) ?? null;
  }

  private isStaleOrActive(rec: GuardRecord, snap: AgentSnapshotLike | null): boolean {
    if (!snap || snap.archivedAt) return true;
    if (snap.status === "running" || snap.status === "initializing") return true;
    if (hasNewerUserPrompt(rec.lastUserMessageAt, snap.lastUserMessageAt)) return true;
    return false;
  }

  private async processSnoozed(
    rec: GuardRecord,
    paseo: PaseoApi,
    settings: ReplyGuardSettings,
    now: number,
  ): Promise<void> {
    if (!rec.snoozeUntil || rec.snoozeUntil > now) return;
    const snap = await this.refreshAgent(paseo, rec.agentId);
    if (this.isStaleOrActive(rec, snap)) {
      this.store.delete(rec.agentId);
      return;
    }

    const unreadRes = await markAgentUnreadOnHost(rec.agentId, { workspaceId: snap?.workspaceId });
    const title = snap?.title ?? rec.title ?? rec.agentId;
    const nextCount = (rec.recallCount ?? 0) + (unreadRes.ok ? 1 : 0);
    const reason = "定时延后到期，已推回 Better Paseo 待查看";
    this.store.set({
      ...rec,
      title,
      state: unreadRes.ok ? "needs_reply" : "error",
      reason: unreadRes.ok ? reason : `标回未读失败：${unreadRes.error ?? "未知错误"}`,
      recallCount: nextCount,
      readAt: null,
      reopenedAt: unreadRes.ok ? now : rec.reopenedAt,
      snoozeUntil: null,
      updatedAt: now,
      llmVerdict: "needs_reply",
      unreadMode: unreadRes.ok ? (unreadRes.daemonMarked ? "daemon" : "board") : rec.unreadMode,
    });

    if (unreadRes.ok && settings.sendNotification) {
      await this.sendReminder(
        rec.agentId,
        title,
        "你设置的稍后提醒已到期，请查看回复",
        `snooze:${rec.agentId}:${rec.snoozeUntil}`,
      );
    }
  }

  private async processUnread(rec: GuardRecord, paseo: PaseoApi, now: number): Promise<void> {
    const snap = await this.refreshAgent(paseo, rec.agentId);
    if (this.isStaleOrActive(rec, snap)) {
      this.store.delete(rec.agentId);
      return;
    }
    // User opened the chat -> Paseo cleared requiresAttention -> start grace timer.
    if (snap && snap.requiresAttention === false) {
      this.store.set({
        ...rec,
        title: snap.title ?? rec.title,
        state: "watching",
        readAt: now,
        updatedAt: now,
      });
    }
  }

  /**
   * Already recalled to "待查看", waiting for user action.
   * If user clicks open the chat a 2nd/3rd time (`requiresAttention` drops back to false)
   * without replying, archiving, closing the tab, or explicitly marking read in Better Paseo,
   * enter `watching` again so it gets re-recalled after `graceMinutes` (with 0 extra LLM cost!).
   */
  private async processNeedsReply(
    rec: GuardRecord,
    paseo: PaseoApi,
    now: number,
    explicitUnreads: Map<string, number>,
  ): Promise<void> {
    const snap = await this.refreshAgent(paseo, rec.agentId);
    if (this.isStaleOrActive(rec, snap)) {
      this.store.delete(rec.agentId);
      return;
    }
    const stillBoardUnread = rec.unreadMode === "board" && explicitUnreads.has(rec.agentId);
    if (!stillBoardUnread && snap && snap.requiresAttention === false) {
      this.store.set({
        ...rec,
        title: snap.title ?? rec.title,
        state: "watching",
        readAt: now,
        updatedAt: now,
        unreadMode: null,
      });
    }
  }

  private async processWatching(
    rec: GuardRecord,
    paseo: PaseoApi,
    settings: ReplyGuardSettings,
    now: number,
    explicitUnreads: Map<string, number>,
  ): Promise<void> {
    const snap = await this.refreshAgent(paseo, rec.agentId);
    if (this.isStaleOrActive(rec, snap)) {
      this.store.delete(rec.agentId);
      return;
    }
    // If user manually marked unread in Paseo or Better Paseo, return to unread / needs_reply without calling LLM.
    const boardUnreadMs = explicitUnreads.get(rec.agentId);
    const markedUnreadOnBoard =
      boardUnreadMs !== undefined && boardUnreadMs > (rec.readAt ?? rec.turnFinishedAt ?? 0);
    if ((snap && snap.requiresAttention === true) || markedUnreadOnBoard) {
      this.store.set({
        ...rec,
        title: snap?.title ?? rec.title,
        state: rec.llmVerdict === "needs_reply" ? "needs_reply" : "unread",
        readAt: null,
        updatedAt: now,
        unreadMode: snap?.requiresAttention === true ? "daemon" : "board",
      });
      return;
    }

    const readAt = rec.readAt ?? rec.turnFinishedAt ?? now;
    const graceMs = Math.max(1, settings.graceMinutes) * 60_000;
    if (now - readAt < graceMs) return;

    // Already confirmed by LLM (or user manual mark-unread/snooze) for this turn ->
    // re-recall directly without spending extra LLM tokens!
    if (rec.llmVerdict === "needs_reply") {
      await this.reRecallConfirmedAgent(rec, snap, settings, now);
      return;
    }

    await this.runClassification(rec.agentId, paseo, settings, {
      manual: false,
      autoMarkUnread: true,
    });
  }

  private async reRecallConfirmedAgent(
    rec: GuardRecord,
    snap: AgentSnapshotLike | null,
    settings: ReplyGuardSettings,
    now: number,
  ): Promise<void> {
    const unreadRes = await markAgentUnreadOnHost(rec.agentId, { workspaceId: snap?.workspaceId });
    const title = snap?.title ?? rec.title ?? rec.agentId;
    const nextCount = (rec.recallCount ?? 0) + (unreadRes.ok ? 1 : 0);
    const baseReason = rec.reason || "此任务仍在等你回复";

    this.store.set({
      ...rec,
      title,
      state: unreadRes.ok ? "needs_reply" : "error",
      reason: unreadRes.ok ? baseReason : `${baseReason}（再次标回未读失败：${unreadRes.error ?? "未知错误"}）`,
      recallCount: nextCount,
      readAt: null,
      reopenedAt: unreadRes.ok ? now : rec.reopenedAt,
      updatedAt: now,
      unreadMode: unreadRes.ok ? (unreadRes.daemonMarked ? "daemon" : "board") : rec.unreadMode,
    });

    console.log(
      `[reply-guard] ${rec.agentId} -> re-recall #${nextCount} (cached LLM verdict, 0 tokens): ${baseReason}`,
    );

    if (unreadRes.ok && settings.sendNotification) {
      const prefix = nextCount > 1 ? `待回复（第 ${nextCount} 次召回）` : "待回复";
      await this.sendReminder(
        rec.agentId,
        `${prefix}：${title}`,
        baseReason,
        `reply-guard:${rec.agentId}:recall:${nextCount}`,
      );
    }
  }

  private async runClassification(
    agentId: string,
    paseo: PaseoApi,
    settings: ReplyGuardSettings,
    options: { manual: boolean; autoMarkUnread: boolean },
  ): Promise<{ ok: boolean; error: string | null; status: AgentGuardStatus }> {
    if (this.inFlightChecks.has(agentId)) {
      return { ok: true, error: null, status: this.store.getPublic(agentId) };
    }
    this.inFlightChecks.add(agentId);

    const prev = this.store.get(agentId);
    const beforeSnap = await this.refreshAgent(paseo, agentId);
    if (!beforeSnap || beforeSnap.archivedAt) {
      this.inFlightChecks.delete(agentId);
      this.store.delete(agentId);
      return { ok: false, error: "会话不存在或已归档", status: this.store.getPublic(agentId) };
    }
    if (beforeSnap.status === "running" || beforeSnap.status === "initializing") {
      this.inFlightChecks.delete(agentId);
      return { ok: false, error: "会话正在运行中", status: this.store.getPublic(agentId) };
    }

    const startedAt = Date.now();
    const baselineUserAt = beforeSnap.lastUserMessageAt ?? prev?.lastUserMessageAt ?? null;
    this.store.set({
      agentId,
      title: beforeSnap.title ?? prev?.title ?? null,
      state: "checking",
      reason: "AI 正在判断是否需要你回复…",
      category: prev?.category ?? null,
      recallCount: prev?.recallCount ?? 0,
      turnFinishedAt: prev?.turnFinishedAt ?? startedAt,
      readAt: prev?.readAt ?? startedAt,
      checkedAt: prev?.checkedAt ?? null,
      reopenedAt: prev?.reopenedAt ?? null,
      snoozeUntil: null,
      updatedAt: startedAt,
      lastUserMessageAt: baselineUserAt,
      llmVerdict: prev?.llmVerdict ?? null,
      unreadMode: prev?.unreadMode ?? null,
    });

    try {
      const result = await classifyAgentReplyNeed(
        paseo,
        agentId,
        beforeSnap.cwd ?? process.cwd(),
        settings,
        beforeSnap.workspaceId,
      );

      // Re-verify agent did not start a new turn, get archived, or get dismissed while LLM ran.
      const currentRec = this.store.get(agentId);
      if (currentRec && currentRec.state === "dismissed") {
        return { ok: true, error: null, status: this.store.getPublic(agentId) };
      }
      if (settings.respectBetterPaseoMarkRead) {
        const explicitReads = await readBetterPaseoExplicitReads();
        const explicitReadMs = explicitReads.get(agentId);
        const anchorMs = prev?.reopenedAt ?? prev?.turnFinishedAt ?? 0;
        if (explicitReadMs !== undefined && explicitReadMs >= anchorMs) {
          this.store.set({
            ...(currentRec ?? {
              agentId,
              title: beforeSnap.title ?? null,
              recallCount: 0,
              turnFinishedAt: startedAt,
              readAt: startedAt,
              checkedAt: null,
              reopenedAt: null,
              snoozeUntil: null,
              lastUserMessageAt: baselineUserAt,
              llmVerdict: null,
              unreadMode: null,
            }),
            state: "dismissed",
            reason: "已在 Better Paseo 明确标为已读，停止召回",
            category: "explicit_read",
            updatedAt: Date.now(),
          });
          return { ok: true, error: null, status: this.store.getPublic(agentId) };
        }
      }

      const afterSnap = await this.refreshAgent(paseo, agentId);
      if (
        !afterSnap ||
        afterSnap.archivedAt ||
        afterSnap.status === "running" ||
        afterSnap.status === "initializing" ||
        hasNewerUserPrompt(baselineUserAt, afterSnap.lastUserMessageAt)
      ) {
        this.store.delete(agentId);
        return { ok: true, error: null, status: this.store.getPublic(agentId) };
      }

      const doneAt = Date.now();
      const title = afterSnap.title ?? beforeSnap.title ?? agentId;

      if (!result.needs_reply) {
        this.store.set({
          agentId,
          title,
          state: "not_needed",
          reason: result.reason,
          category: result.category,
          recallCount: prev?.recallCount ?? 0,
          turnFinishedAt: prev?.turnFinishedAt ?? startedAt,
          readAt: prev?.readAt ?? startedAt,
          checkedAt: doneAt,
          reopenedAt: prev?.reopenedAt ?? null,
          snoozeUntil: null,
          updatedAt: doneAt,
          lastUserMessageAt: baselineUserAt,
          llmVerdict: "not_needed",
          unreadMode: null,
        });
        console.log(`[reply-guard] ${agentId} -> not_needed (${result.category}): ${result.reason}`);
        return { ok: true, error: null, status: this.store.getPublic(agentId) };
      }

      let reopenedAt: number | null = prev?.reopenedAt ?? null;
      let unreadError: string | null = null;
      let nextRecallCount = prev?.recallCount ?? 0;
      let unreadMode: "daemon" | "board" | null = prev?.unreadMode ?? null;
      if (options.autoMarkUnread) {
        const unreadRes = await markAgentUnreadOnHost(agentId, {
          workspaceId: afterSnap.workspaceId ?? beforeSnap.workspaceId,
        });
        if (unreadRes.ok) {
          reopenedAt = doneAt;
          nextRecallCount += 1;
          unreadMode = unreadRes.daemonMarked ? "daemon" : "board";
        } else {
          unreadError = unreadRes.error;
        }
      }

      this.store.set({
        agentId,
        title,
        state: "needs_reply",
        reason: unreadError ? `${result.reason}（标回未读失败：${unreadError}）` : result.reason,
        category: result.category,
        recallCount: nextRecallCount,
        turnFinishedAt: prev?.turnFinishedAt ?? startedAt,
        readAt: null,
        checkedAt: doneAt,
        reopenedAt,
        snoozeUntil: null,
        updatedAt: doneAt,
        lastUserMessageAt: baselineUserAt,
        llmVerdict: "needs_reply",
        unreadMode,
      });

      console.log(
        `[reply-guard] ${agentId} -> needs_reply (${result.category}): ${result.reason} | markUnread=${unreadError ? `err:${unreadError}` : "ok"}`,
      );

      if (!options.manual && settings.sendNotification) {
        await this.sendReminder(
          agentId,
          `待回复：${title}`,
          result.reason,
          `reply-guard:${agentId}:recall:${nextRecallCount}`,
        );
      }

      return { ok: true, error: unreadError, status: this.store.getPublic(agentId) };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(`[reply-guard] classify failed for ${agentId}: ${msg}`);
      this.store.set({
        agentId,
        title: beforeSnap.title ?? prev?.title ?? null,
        state: "error",
        reason: `AI 判定失败：${msg.slice(0, 50)}`,
        category: null,
        recallCount: prev?.recallCount ?? 0,
        turnFinishedAt: prev?.turnFinishedAt ?? startedAt,
        readAt: prev?.readAt ?? startedAt,
        checkedAt: Date.now(),
        reopenedAt: prev?.reopenedAt ?? null,
        snoozeUntil: null,
        updatedAt: Date.now(),
        lastUserMessageAt: baselineUserAt,
        llmVerdict: prev?.llmVerdict ?? null,
        unreadMode: prev?.unreadMode ?? null,
      });
      return { ok: false, error: msg, status: this.store.getPublic(agentId) };
    } finally {
      this.inFlightChecks.delete(agentId);
    }
  }

  private async sendReminder(
    agentId: string,
    title: string,
    reason: string,
    key: string,
  ): Promise<void> {
    try {
      const res = await this.notifications.send({
        title,
        body: reason,
        key,
        open: { type: "agent", agentId },
      });
      if (res.status === "suppressed") {
        console.log(`[reply-guard] notification suppressed (focused) for ${agentId}`);
      }
    } catch (error) {
      console.error(
        `[reply-guard] notification error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
