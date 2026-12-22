import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createReplyGuardPill } from "./client/pill";
import { ReplyGuardSettingsScreen } from "./client/settings";
import { createTabCloseTracker } from "./client/tab-watch";
import { checkNowRpc, markUnreadNowRpc } from "./shared/contracts";

export default function contribute(client: PluginClientContext) {
  const tabTracker = createTabCloseTracker(client);
  const ReplyGuardPill = createReplyGuardPill((workspaceId, agentId) => {
    tabTracker.watchWorkspace(workspaceId, agentId);
  });

  const stopSettings = client.addSettingsScreen({
    id: "reply-guard",
    title: "回复哨兵",
    icon: "BellRing",
    Component: ReplyGuardSettingsScreen,
  });

  const stopPill = client.addComposerPillItem({
    id: "reply-guard-pill",
    title: "回复哨兵",
    Component: ReplyGuardPill,
  });

  const stopCheckCmd = client.addCommandCenterItem({
    id: "check-reply-now",
    title: "用 AI 判定当前会话是否需要回复",
    icon: "Sparkles",
    context: "agent",
    keywords: ["reply", "guard", "unread", "回复", "待查看", "判定"],
    async onSelect({ agent, rpc }) {
      await rpc(checkNowRpc, { agentId: agent.id, autoMarkUnread: true });
    },
  });

  const stopUnreadCmd = client.addCommandCenterItem({
    id: "mark-unread-now",
    title: "标回未读（推回 Better Paseo 待查看）",
    icon: "BellRing",
    context: "agent",
    keywords: ["unread", "review", "未读", "待查看"],
    async onSelect({ agent, rpc }) {
      await rpc(markUnreadNowRpc, { agentId: agent.id });
    },
  });

  const stopSlash = client.addSlashCommand({
    name: "reply-check",
    description: "立即用 AI 判定当前会话是否需要回复（需回复时自动标回未读）",
    argumentHint: "",
    context: "agent",
    async onSubmit({ agent, rpc }) {
      await rpc(checkNowRpc, { agentId: agent.id, autoMarkUnread: true });
    },
  });

  return () => {
    stopSlash();
    stopUnreadCmd();
    stopCheckCmd();
    stopPill();
    stopSettings();
    tabTracker.stopAll();
  };
}
