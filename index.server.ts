import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  checkNowRpc,
  dismissAgentRpc,
  getAgentGuardRpc,
  listProviderModelsRpc,
  listProvidersRpc,
  listTrackedRpc,
  markUnreadNowRpc,
  snoozeAgentRpc,
  syncBotAgentsRpc,
  watchAgentGuardSubscription,
} from "./shared/contracts";
import {
  DEFAULT_REPLY_GUARD_SETTINGS,
  replyGuardSettings,
  type ReplyGuardSettings,
} from "./shared/settings";
import {
  ensureBotAgentVisibleInTasks,
  syncAllPersonalAssistantAgents,
} from "./server/bot-bridge";
import { GuardStore } from "./server/store";
import { ReplyGuardWatcher } from "./server/watcher";

export default function contribute(server: PluginServerContext) {
  const settingsStore = server.registerSettings(replyGuardSettings);
  const store = new GuardStore();

  async function readSettings(): Promise<ReplyGuardSettings> {
    const state = await settingsStore.read();
    if (state.status === "ready") return state.values;
    return DEFAULT_REPLY_GUARD_SETTINGS;
  }

  const watcher = new ReplyGuardWatcher(store, readSettings, server.notifications);
  let initialBotSyncStarted = false;

  const maybeInitialBotSync = (paseo: Parameters<typeof syncAllPersonalAssistantAgents>[0]) => {
    if (initialBotSyncStarted) return;
    initialBotSyncStarted = true;
    void readSettings()
      .then((settings) => {
        if (settings.includePersonalAssistantsInTasks) {
          return syncAllPersonalAssistantAgents(paseo);
        }
        return null;
      })
      .catch(() => {});
  };

  const maybeBridgeAgent = async (
    paseo: Parameters<typeof ensureBotAgentVisibleInTasks>[0],
    agentId: string,
  ) => {
    const settings = await readSettings();
    if (!settings.includePersonalAssistantsInTasks) return;
    await ensureBotAgentVisibleInTasks(paseo, agentId);
  };

  const stopCreateAfter = server.addHook("agent.create.after", async (payload, { paseo }) => {
    watcher.attachPaseo(paseo);
    maybeInitialBotSync(paseo);
    if (!payload.agent.background) {
      await maybeBridgeAgent(paseo, payload.agent.id);
    }
  });

  const stopTurnBefore = server.addHook("agent.turn.before", async (payload, { paseo }) => {
    maybeInitialBotSync(paseo);
    await watcher.onTurnBefore(payload.agent.id, paseo);
    if (!payload.agent.background) {
      void maybeBridgeAgent(paseo, payload.agent.id).catch(() => {});
    }
  });

  const stopTurnAfter = server.addHook("agent.turn.after", async (payload, { paseo }) => {
    maybeInitialBotSync(paseo);
    if (!payload.agent.background) {
      void maybeBridgeAgent(paseo, payload.agent.id).catch(() => {});
    }
    await watcher.onTurnAfter(payload.agent, payload.outcome.kind, paseo);
  });

  const stopArchiveAfter = server.addHook("agent.archive.after", async (payload, { paseo }) => {
    watcher.attachPaseo(paseo);
    await watcher.onArchiveAfter(payload.agent.id);
  });

  server.handle(getAgentGuardRpc, ({ agentId }, { paseo }) => {
    watcher.attachPaseo(paseo);
    maybeInitialBotSync(paseo);
    return watcher.getStatus(agentId);
  });

  server.handle(watchAgentGuardSubscription, ({ agentId }, { paseo, push, signal }) => {
    watcher.attachPaseo(paseo);
    if (signal.aborted) return;
    void push(watcher.getStatus(agentId)).catch(() => {});
    const unsubscribe = store.subscribe(agentId, (next) => {
      if (signal.aborted) return;
      void push(next).catch(() => {});
    });
    return () => {
      unsubscribe();
    };
  });

  server.handle(dismissAgentRpc, async ({ agentId, reason, source }, { paseo }) => {
    const status = await watcher.dismiss(agentId, paseo, { reason, source });
    return { ok: true, status };
  });

  server.handle(markUnreadNowRpc, async ({ agentId }, { paseo }) => {
    return watcher.markUnreadNow(agentId, paseo);
  });

  server.handle(snoozeAgentRpc, async ({ agentId, minutes }, { paseo }) => {
    const status = await watcher.snooze(agentId, minutes, paseo);
    return { ok: true, status };
  });

  server.handle(checkNowRpc, async ({ agentId, autoMarkUnread }, { paseo }) => {
    return watcher.checkNow(agentId, paseo, autoMarkUnread ?? true);
  });

  server.handle(listTrackedRpc, (_input, { paseo }) => {
    watcher.attachPaseo(paseo);
    return watcher.listTracked();
  });

  server.handle(listProvidersRpc, async (_input, { paseo }) => {
    watcher.attachPaseo(paseo);
    try {
      const catalog = await paseo.providers.listAvailable();
      if (catalog.error) {
        return { providers: [], error: catalog.error };
      }
      const sorted = [
        ...catalog.providers.filter((p) => p.available),
        ...catalog.providers.filter((p) => !p.available),
      ];
      const LABELS: Record<string, string> = {
        "codebuddy-code": "Codebuddy Code",
        antigravity: "Antigravity",
        codex: "Codex",
        claude: "Claude",
        copilot: "Copilot",
        opencode: "OpenCode",
        pi: "Pi",
        omp: "Oh My Pi",
        muse: "Muse Code",
      };
      return {
        providers: sorted.map((p) => ({
          id: p.provider,
          label: LABELS[p.provider] || p.provider,
          available: Boolean(p.available),
        })),
        error: null,
      };
    } catch (error) {
      return {
        providers: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  server.handle(listProviderModelsRpc, async ({ provider }, { paseo }) => {
    watcher.attachPaseo(paseo);
    try {
      const result = await paseo.providers.listModels(provider, { cwd: process.cwd() });
      if (result.error) {
        return { models: [], error: result.error };
      }
      const selectable = (result.models ?? []).filter((m) => m.isSelectable !== false);
      return {
        models: selectable.map((m) => ({
          id: m.id,
          label: m.label || m.id,
          isDefault: Boolean(m.isDefault),
        })),
        error: null,
      };
    } catch (error) {
      return {
        models: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  server.handle(syncBotAgentsRpc, async (_input, { paseo }) => {
    watcher.attachPaseo(paseo);
    return syncAllPersonalAssistantAgents(paseo);
  });

  return () => {
    stopArchiveAfter();
    stopTurnAfter();
    stopTurnBefore();
    stopCreateAfter();
    watcher.stop();
  };
}
