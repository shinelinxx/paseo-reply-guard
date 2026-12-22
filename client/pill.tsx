import {
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  useAgent,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  checkNowRpc,
  dismissAgentRpc,
  emptyGuardStatus,
  getAgentGuardRpc,
  markUnreadNowRpc,
  snoozeAgentRpc,
  watchAgentGuardSubscription,
  type AgentGuardStatus,
} from "../shared/contracts";

function formatClock(ts: number | null): string {
  if (!ts) return "";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function stateBadgeMeta(
  status: AgentGuardStatus,
  colors: PluginComposerPillPopoverProps["theme"]["colors"],
): { label: string; color: string } {
  const recallSuffix = status.recallCount > 1 ? `（第 ${status.recallCount} 次召回）` : "";
  switch (status.state) {
    case "needs_reply":
      return { label: `AI 判定：需要回复${recallSuffix}`, color: colors.statusWarning };
    case "snoozed":
      return { label: `已延后至 ${formatClock(status.snoozeUntil)}`, color: colors.accent };
    case "checking":
      return { label: "AI 判定中…", color: colors.accent };
    case "watching":
      return {
        label: status.recallCount > 0 ? "二次点开观察中（未回将再次召回）" : "静默观察中",
        color: colors.foregroundMuted,
      };
    case "unread":
      return { label: "未读（已在 Better Paseo 待查看）", color: colors.statusSuccess };
    case "not_needed":
      return { label: "AI 判定：无需回复", color: colors.statusSuccess };
    case "dismissed":
      return { label: "已停止本轮召回", color: colors.foregroundMuted };
    case "error":
      return { label: "判定异常", color: colors.statusDanger };
    default:
      return { label: "空闲（未触发观察）", color: colors.foregroundMuted };
  }
}

function useLiveGuardStatus(agentId: string): [AgentGuardStatus, (next: AgentGuardStatus) => void] {
  const [status, setStatus] = useState<AgentGuardStatus>(() => emptyGuardStatus(agentId));
  const getAgentGuard = useRpc(getAgentGuardRpc);

  useEffect(() => {
    let active = true;
    setStatus(emptyGuardStatus(agentId));
    void getAgentGuard({ agentId })
      .then((res) => {
        if (active) setStatus(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [agentId, getAgentGuard]);

  const input = useMemo(() => ({ agentId }), [agentId]);
  useSubscription(watchAgentGuardSubscription, input, (event) => {
    setStatus(event);
  });

  return [status, setStatus];
}

function ReplyGuardPopover({ agentId, theme, close }: PluginComposerPillPopoverProps) {
  const [status, setStatus] = useLiveGuardStatus(agentId);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const dismissAgent = useRpc(dismissAgentRpc);
  const markUnreadNow = useRpc(markUnreadNowRpc);
  const snoozeAgent = useRpc(snoozeAgentRpc);
  const checkNow = useRpc(checkNowRpc);

  const c = theme.colors;
  const badge = stateBadgeMeta(status, c);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    setFeedback(null);
    try {
      await fn();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14, gap: 12 }}>
        <View style={{ gap: 4 }}>
          <Text
            style={{
              color: c.foreground,
              fontSize: theme.fontSize?.base ?? 14,
              fontWeight: "600",
            }}
          >
            回复哨兵 · Better Paseo 伴侣
          </Text>
          <Text
            style={{
              color: badge.color,
              fontSize: theme.fontSize?.sm ?? 12,
              fontWeight: "500",
            }}
          >
            {badge.label}
          </Text>
          {status.reason ? (
            <Text style={{ color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
              {status.reason}
            </Text>
          ) : null}
        </View>

        <View style={{ gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            disabled={busy !== null}
            onPress={() =>
              void runAction("unread", async () => {
                const res = await markUnreadNow({ agentId });
                setStatus(res.status);
                if (res.ok) {
                  setFeedback("已标回未读，卡片已推回 Better Paseo「待查看」");
                } else {
                  setFeedback(res.error ?? "标回未读失败");
                }
              })
            }
            style={{
              backgroundColor: c.accent,
              borderRadius: 8,
              paddingHorizontal: 12,
              paddingVertical: 9,
            }}
          >
            <Text
              style={{
                color: c.accentForeground,
                fontSize: theme.fontSize?.sm ?? 13,
                fontWeight: "600",
              }}
            >
              {busy === "unread" ? "处理中…" : "立刻标回未读（推回 Better Paseo 待查看）"}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            disabled={busy !== null}
            onPress={() =>
              void runAction("dismiss", async () => {
                const res = await dismissAgent({ agentId, source: "manual" });
                setStatus(res.status);
                close();
              })
            }
            style={{
              backgroundColor: c.surface1,
              borderColor: c.border,
              borderWidth: 1,
              borderRadius: 8,
              paddingHorizontal: 12,
              paddingVertical: 9,
            }}
          >
            <Text style={{ color: c.foreground, fontSize: theme.fontSize?.sm ?? 13 }}>
              {busy === "dismiss" ? "处理中…" : "本轮无需回复（明确标为已读，不再召回）"}
            </Text>
          </Pressable>
        </View>

        <View style={{ gap: 6 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
            稍后自动推回「待查看」：
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {[
              { label: "15 分钟", minutes: 15 },
              { label: "30 分钟", minutes: 30 },
              { label: "1 小时", minutes: 60 },
              { label: "2 小时", minutes: 120 },
            ].map((item) => (
              <Pressable
                key={item.minutes}
                accessibilityRole="button"
                disabled={busy !== null}
                onPress={() =>
                  void runAction(`snooze-${item.minutes}`, async () => {
                    const res = await snoozeAgent({ agentId, minutes: item.minutes });
                    setStatus(res.status);
                    setFeedback(`已设 ${item.label} 后自动标回未读`);
                  })
                }
                style={{
                  backgroundColor: c.surface1,
                  borderColor: c.border,
                  borderWidth: 1,
                  borderRadius: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                }}
              >
                <Text style={{ color: c.foreground, fontSize: theme.fontSize?.sm ?? 12 }}>
                  {item.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        <Pressable
          accessibilityRole="button"
          disabled={busy !== null || status.state === "checking"}
          onPress={() =>
            void runAction("check", async () => {
              const res = await checkNow({ agentId, autoMarkUnread: true });
              setStatus(res.status);
              if (!res.ok && res.error) {
                setFeedback(res.error);
              } else if (res.status.state === "needs_reply") {
                setFeedback(`AI 确认需要回复：${res.status.reason ?? ""}`);
              } else {
                setFeedback(`AI 确认无需回复：${res.status.reason ?? ""}`);
              }
            })
          }
          style={{
            backgroundColor: c.surface2,
            borderColor: c.border,
            borderWidth: 1,
            borderRadius: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
          }}
        >
          <Text style={{ color: c.foreground, fontSize: theme.fontSize?.sm ?? 12 }}>
            {busy === "check" || status.state === "checking"
              ? "AI 正在分析最近对话…"
              : "立即让 AI 判定一次是否需要回复"}
          </Text>
        </Pressable>

        {feedback ? (
          <Text style={{ color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
            {feedback}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

export function createReplyGuardPill(onTabSeen: (workspaceId: string, agentId: string) => void) {
  return function ReplyGuardPill({ workspaceId, agentId, openPopover }: PluginComposerPillItemProps) {
    const agent = useAgent(agentId, (a) => ({
      status: a.status,
      background: a.background,
    }));
    const [guard] = useLiveGuardStatus(agentId);

    useEffect(() => {
      onTabSeen(workspaceId, agentId);
    }, [workspaceId, agentId]);

    if (!agent || agent.background) return null;
    if (agent.status === "running" || agent.status === "initializing") return null;

    if (guard.state === "needs_reply") {
      const label = guard.recallCount > 1 ? `待回复 ×${guard.recallCount}` : "待回复";
      return (
        <ComposerPill
          icon="BellRing"
          label={label}
          title={guard.reason ? `待回复：${guard.reason}` : "AI 判定此会话需要回复"}
          onPress={() => openPopover(ReplyGuardPopover)}
        />
      );
    }

    if (guard.state === "snoozed") {
      return (
        <ComposerPill
          icon="Clock"
          label={`延后 ${formatClock(guard.snoozeUntil)}`}
          title={guard.reason ?? "已设置稍后标回未读"}
          onPress={() => openPopover(ReplyGuardPopover)}
        />
      );
    }

    if (guard.state === "checking") {
      return (
        <ComposerPill
          icon="Sparkles"
          label="AI 判定中…"
          title="正在用轻量模型判断是否需要回复"
          onPress={() => openPopover(ReplyGuardPopover)}
        />
      );
    }

    if (guard.state === "watching") {
      return (
        <ComposerPill
          icon="Eye"
          label={guard.recallCount > 0 ? "待再次召回" : "观察中"}
          title={
            guard.recallCount > 0
              ? "已确认需回复，若稍后未回复/未标已读/未关 Tab 将再次推回待查看"
              : "点开后若未回复，到期将由 AI 判定是否推回 Better Paseo 待查看"
          }
          onPress={() => openPopover(ReplyGuardPopover)}
        />
      );
    }

    return (
      <ComposerPill
        icon="Bookmark"
        label="稍后再回"
        title="标回未读、设置延后提醒或立即让 AI 判定是否需要回复"
        onPress={() => openPopover(ReplyGuardPopover)}
      />
    );
  };
}
