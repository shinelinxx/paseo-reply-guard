import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { updateAgentLabelsBatchOnHost } from "./daemon-unread";

type PaseoApi = PluginHandlerContext["paseo"];

const BOT_METADATA_KEY = "personal-assistants.bot-id";
const BETTER_PASEO_ROLE_LABEL = "paseo-bots.session-role";
const BETTER_PASEO_ROLE_VALUE = "dispatched-worker";

interface BotCandidateAgent {
  id: string;
  background?: boolean;
  archivedAt?: string | null;
  labels?: Record<string, string> | null;
  metadata?: Record<string, unknown> | null;
}

function isPersonalAssistantChat(agent: BotCandidateAgent): boolean {
  if (agent.background) return false;
  if (agent.archivedAt) return false;
  const labels = agent.labels ?? {};
  if (labels["paseo.parent-agent-id"]) return false;
  const botId = agent.metadata?.[BOT_METADATA_KEY];
  return typeof botId === "string" && botId.trim().length > 0;
}

function needsBetterPaseoRoleLabel(agent: BotCandidateAgent): boolean {
  return agent.labels?.[BETTER_PASEO_ROLE_LABEL] !== BETTER_PASEO_ROLE_VALUE;
}

/**
 * Ensures one Personal Assistant interactive chat carries Better Paseo's
 * allowlist label so it appears on Better Paseo's Tasks board despite living
 * inside a `background: true` bot workspace.
 */
export async function ensureBotAgentVisibleInTasks(
  paseo: PaseoApi,
  agentId: string,
): Promise<boolean> {
  const refreshed = await paseo.agents.ref(agentId).refresh().catch(() => null);
  const snap = refreshed?.agent as BotCandidateAgent | undefined;
  if (!snap) return false;
  if (!isPersonalAssistantChat(snap) || !needsBetterPaseoRoleLabel(snap)) return false;

  const nextLabels: Record<string, string> = {
    ...(snap.labels ?? {}),
    [BETTER_PASEO_ROLE_LABEL]: BETTER_PASEO_ROLE_VALUE,
  };
  const res = await updateAgentLabelsBatchOnHost([{ agentId, labels: nextLabels }]);
  if (res.ok) {
    console.log(
      `[reply-guard] bridged personal-assistant agent ${agentId} to Better Paseo Tasks`,
    );
  }
  return res.ok;
}

/**
 * Scans all active (unarchived) agents on the host and tags any top-level
 * non-background Personal Assistant chats that are not yet visible on Better Paseo.
 */
export async function syncAllPersonalAssistantAgents(
  paseo: PaseoApi,
): Promise<{ ok: boolean; totalBots: number; updatedCount: number; error: string | null }> {
  const toUpdate: Array<{ agentId: string; labels: Record<string, string> }> = [];
  let totalBots = 0;
  let cursor: string | undefined;

  try {
    for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
      const page = await paseo.agents.list({
        includeBackground: true,
        filter: { includeBackground: true },
        page: { limit: 200, ...(cursor ? { cursor } : {}) },
      });
      for (const entry of page.entries) {
        const agent = entry.agent as unknown as BotCandidateAgent;
        if (!isPersonalAssistantChat(agent)) continue;
        totalBots += 1;
        if (needsBetterPaseoRoleLabel(agent)) {
          toUpdate.push({
            agentId: agent.id,
            labels: {
              ...(agent.labels ?? {}),
              [BETTER_PASEO_ROLE_LABEL]: BETTER_PASEO_ROLE_VALUE,
            },
          });
        }
      }
      const nextCursor = page.pageInfo?.nextCursor ?? undefined;
      if (!nextCursor || nextCursor === cursor) break;
      cursor = nextCursor;
    }

    if (toUpdate.length === 0) {
      return { ok: true, totalBots, updatedCount: 0, error: null };
    }

    const res = await updateAgentLabelsBatchOnHost(toUpdate);
    if (res.ok) {
      console.log(
        `[reply-guard] synced ${res.updatedCount}/${totalBots} personal-assistant agents to Better Paseo Tasks`,
      );
    }
    return {
      ok: res.ok,
      totalBots,
      updatedCount: res.updatedCount,
      error: res.error,
    };
  } catch (error) {
    return {
      ok: false,
      totalBots,
      updatedCount: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
