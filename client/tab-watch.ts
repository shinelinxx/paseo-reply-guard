import type { PluginClientContext } from "@getpaseo/plugin/client";
import { dismissAgentRpc } from "../shared/contracts";

interface WorkspaceWatcher {
  stop: () => void;
  openAgents: Set<string>;
}

/**
 * Watches workspace tab layouts at plugin-root lifetime (so it survives when a
 * tab unmounts because the user closed it). When an agent tab that was open in
 * a workspace disappears while the workspace layout still has active panes,
 * notifies the server to stop recalling that turn (`source: "tab_close"`).
 */
export function createTabCloseTracker(client: PluginClientContext) {
  const watchers = new Map<string, WorkspaceWatcher>();

  const readOpenAgents = (workspaceId: string): { valid: boolean; agents: Set<string> } => {
    try {
      const state = client.workspaceLayout(workspaceId).get();
      if (!state || state.panes.length === 0) {
        return { valid: false, agents: new Set() };
      }
      const agents = new Set<string>();
      for (const tab of state.tabs) {
        const id = tab.params.agentId;
        if (typeof id === "string" && id.length > 0) {
          agents.add(id);
        }
      }
      return { valid: true, agents };
    } catch {
      return { valid: false, agents: new Set() };
    }
  };

  function watchWorkspace(workspaceId: string, knownAgentId?: string): void {
    let entry = watchers.get(workspaceId);
    if (!entry) {
      let layout;
      try {
        layout = client.workspaceLayout(workspaceId);
      } catch {
        return;
      }
      const initial = readOpenAgents(workspaceId);
      const openAgents = new Set(initial.agents);
      if (knownAgentId && initial.valid) {
        openAgents.add(knownAgentId);
      }
      const stop = layout.subscribe(() => {
        const current = readOpenAgents(workspaceId);
        if (!current.valid) return;
        const closed: string[] = [];
        for (const prevId of openAgents) {
          if (!current.agents.has(prevId)) {
            closed.push(prevId);
          }
        }
        openAgents.clear();
        for (const id of current.agents) {
          openAgents.add(id);
        }
        for (const agentId of closed) {
          void client
            .rpc(dismissAgentRpc, {
              agentId,
              source: "tab_close",
              reason: "已关闭会话标签页，停止召回",
            })
            .catch(() => {});
        }
      });
      entry = { stop, openAgents };
      watchers.set(workspaceId, entry);
      return;
    }

    if (knownAgentId) {
      const current = readOpenAgents(workspaceId);
      if (current.valid && current.agents.has(knownAgentId)) {
        entry.openAgents.add(knownAgentId);
      }
    }
  }

  function stopAll(): void {
    for (const watcher of watchers.values()) {
      watcher.stop();
    }
    watchers.clear();
  }

  return { watchWorkspace, stopAll };
}
