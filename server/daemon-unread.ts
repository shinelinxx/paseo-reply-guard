import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const HOST_MODULES = [
  "@getpaseo/client/internal/daemon-client",
  "@getpaseo/server/daemon-control",
  "ws",
] as const;

const UNREAD_TIMEOUT_MS = 10_000;
const LEGACY_CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function readLegacyLocalCredential(home: string): string | undefined {
  try {
    const value = readFileSync(join(home, "local-credential"), "utf8").trim();
    return LEGACY_CREDENTIAL_PATTERN.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

interface DaemonAgentSummary {
  id: string;
  workspaceId?: string | null;
  status?: string;
  archivedAt?: string | null;
  background?: boolean;
  requiresAttention?: boolean;
  updatedAt?: string | null;
  pendingPermissions?: unknown[] | null;
  labels?: Record<string, string>;
}

interface HostDaemonClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  markAgentUnread?(agentId: string): Promise<void>;
  markWorkspaceUnread?(workspaceId: string): Promise<void>;
  invokePluginRpc?(pluginId: string, method: string, input: unknown): Promise<unknown>;
  fetchAgent?(agentId: string): Promise<{ agent: Omit<DaemonAgentSummary, "id"> } | null>;
  fetchAgents?(options: {
    page?: { limit: number; cursor?: string };
    filter?: { workspaceId?: string; includeBackground?: boolean };
  }): Promise<{ entries: Array<{ agent: DaemonAgentSummary }> }>;
  updateAgent?(agentId: string, updates: { name?: string; labels?: Record<string, string> }): Promise<void>;
}

export interface MarkUnreadResult {
  ok: boolean;
  error: string | null;
  daemonMarked: boolean;
  betterPaseoMarked: boolean;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    });
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function socketTarget(endpoint: string): { url: string; socketPath?: string } | null {
  if (endpoint.startsWith("unix://") || endpoint.startsWith("/")) {
    const socketPath = endpoint.replace(/^unix:\/\//, "");
    return { url: `ws+unix://${socketPath}:/ws`, socketPath };
  }
  if (endpoint.startsWith("pipe://") || endpoint.startsWith("\\\\.\\pipe\\")) {
    const socketPath = endpoint.replace(/^pipe:\/\//, "");
    return { url: `ws+unix://${socketPath}:/ws`, socketPath };
  }
  if (/^[^/\s]+:\d+$/.test(endpoint)) return { url: `ws://${endpoint}/ws` };
  return null;
}

/** Whether this daemon host exposes the internal client modules needed for daemon unread/label calls. */
export function hasHostDaemon(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const req = createRequire(entry);
    for (const id of HOST_MODULES) req.resolve(id);
    return true;
  } catch {
    return false;
  }
}

async function connectHostDaemon(): Promise<HostDaemonClient | null> {
  const entry = process.argv[1];
  if (!entry) return null;
  try {
    const req = createRequire(entry);
    const load = (id: string) => import(pathToFileURL(req.resolve(id)).href);
    const [clientModule, control, ws] = await Promise.all(HOST_MODULES.map(load));
    const home: string = process.env.PASEO_HOME || control.resolvePaseoHome(process.env);
    const instance = (await control.readDaemonInstance(home)) as
      | { listen?: unknown; ownerEndpoint?: unknown }
      | null
      | undefined;
    const ownerEndpoint =
      typeof instance?.ownerEndpoint === "string" && instance.ownerEndpoint.trim()
        ? instance.ownerEndpoint.trim()
        : null;
    const listen =
      typeof instance?.listen === "string" && instance.listen.trim()
        ? instance.listen.trim()
        : null;
    const endpoint = ownerEndpoint ?? listen;
    if (!endpoint) return null;
    const target = socketTarget(endpoint);
    if (!target) return null;
    const WebSocketCtor = ws.default ?? ws.WebSocket;
    const resolveCredential = (): string | undefined => {
      if (ownerEndpoint) return undefined;
      if (typeof control.readLocalCredentialForTarget === "function" && listen) {
        return control.readLocalCredentialForTarget(home, listen) ?? undefined;
      }
      return readLegacyLocalCredential(home);
    };
    const client: HostDaemonClient = new clientModule.DaemonClient({
      url: target.url,
      clientId: "cid_reply_guard",
      clientType: "cli",
      ...(ownerEndpoint ? {} : { localCredential: resolveCredential }),
      connectTimeoutMs: UNREAD_TIMEOUT_MS,
      webSocketFactory: (
        url: string,
        config?: { headers?: Record<string, string>; protocols?: string | string[] },
      ) =>
        new WebSocketCtor(url, config?.protocols, {
          headers: config?.headers,
          ...(target.socketPath ? { socketPath: target.socketPath } : {}),
        }),
      reconnect: { enabled: false },
    });
    try {
      await client.connect();
    } catch (error) {
      console.error(
        `[reply-guard] daemon connect failed (${endpoint}): ${error instanceof Error ? error.message : String(error)}`,
      );
      await client.close().catch(() => {});
      return null;
    }
    return client;
  } catch (error) {
    console.error(
      `[reply-guard] connectHostDaemon error: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/**
 * Marks an agent unread so it bounces back into Better Paseo's "待查看" (Review)
 * column and Paseo's native unread indicator when available.
 *
 * Strategy chain:
 * 1. Native `daemon.markAgentUnread(agentId)` (when exposed by Paseo client).
 * 2. Better Paseo plugin RPC `tasks.unread` via `daemon.invokePluginRpc` (exact per-agent).
 * 3. Native `daemon.markWorkspaceUnread(workspaceId)` when this agent is the top
 *    unread-mark candidate in its workspace (avoids marking a sibling agent).
 */
export async function markAgentUnreadOnHost(
  agentId: string,
  options?: { workspaceId?: string | null },
): Promise<MarkUnreadResult> {
  const daemon = await connectHostDaemon();
  if (!daemon) {
    return {
      ok: false,
      error: "无法连接本地 Paseo daemon",
      daemonMarked: false,
      betterPaseoMarked: false,
    };
  }
  try {
    let daemonMarked = false;
    let betterPaseoMarked = false;
    const errors: string[] = [];

    if (typeof daemon.markAgentUnread === "function") {
      try {
        await withTimeout(daemon.markAgentUnread(agentId), UNREAD_TIMEOUT_MS, "标回未读超时");
        daemonMarked = true;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    if (typeof daemon.invokePluginRpc === "function") {
      try {
        const res = (await withTimeout(
          daemon.invokePluginRpc("better-paseo", "tasks.unread", { agentIds: [agentId] }),
          UNREAD_TIMEOUT_MS,
          "Better Paseo 标回未读超时",
        )) as { ok?: boolean; error?: string | null } | null | undefined;
        if (res && res.ok === true) {
          betterPaseoMarked = true;
        } else if (res?.error) {
          errors.push(res.error);
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    if (!daemonMarked && typeof daemon.markWorkspaceUnread === "function") {
      try {
        let workspaceId = options?.workspaceId ?? null;
        let alreadyAttention = false;
        if (typeof daemon.fetchAgent === "function") {
          const fetched = await withTimeout(
            daemon.fetchAgent(agentId),
            UNREAD_TIMEOUT_MS,
            "读取会话状态超时",
          ).catch(() => null);
          if (fetched?.agent) {
            workspaceId = workspaceId ?? fetched.agent.workspaceId ?? null;
            alreadyAttention = fetched.agent.requiresAttention === true;
          }
        }
        if (alreadyAttention) {
          daemonMarked = true;
        } else if (workspaceId) {
          let safeToMarkWorkspace = true;
          if (typeof daemon.fetchAgents === "function") {
            const listed = await withTimeout(
              daemon.fetchAgents({ filter: { workspaceId }, page: { limit: 200 } }),
              UNREAD_TIMEOUT_MS,
              "检查工作区会话超时",
            ).catch(() => null);
            if (listed?.entries) {
              const candidates = listed.entries
                .map((e) => e.agent)
                .filter((a) => !a.archivedAt && !a.background)
                .filter((a) => a.workspaceId === workspaceId)
                .filter((a) => !a.labels?.["paseo.parent-agent-id"])
                .filter((a) => a.status === "idle" || a.status === "closed" || a.status === "error")
                .filter((a) => a.requiresAttention !== true)
                .filter((a) => (a.pendingPermissions?.length ?? 0) === 0)
                .sort(
                  (left, right) =>
                    (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "") ||
                    left.id.localeCompare(right.id),
                );
              safeToMarkWorkspace = candidates[0]?.id === agentId;
            }
          }
          if (safeToMarkWorkspace) {
            await withTimeout(
              daemon.markWorkspaceUnread(workspaceId),
              UNREAD_TIMEOUT_MS,
              "工作区标回未读超时",
            );
            daemonMarked = true;
          }
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    if (daemonMarked || betterPaseoMarked) {
      return { ok: true, error: null, daemonMarked, betterPaseoMarked };
    }
    return {
      ok: false,
      error: errors[0] ?? "当前 Paseo 版本不支持标回未读",
      daemonMarked: false,
      betterPaseoMarked: false,
    };
  } finally {
    await daemon.close().catch(() => {});
  }
}

export async function updateAgentLabelsBatchOnHost(
  items: ReadonlyArray<{ agentId: string; labels: Record<string, string> }>,
): Promise<{ ok: boolean; updatedCount: number; error: string | null }> {
  if (items.length === 0) return { ok: true, updatedCount: 0, error: null };
  const daemon = await connectHostDaemon();
  if (!daemon) {
    return { ok: false, updatedCount: 0, error: "无法连接本地 Paseo daemon" };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (typeof daemon.updateAgent !== "function") {
      return { ok: false, updatedCount: 0, error: "当前 Paseo 版本不支持 updateAgent" };
    }
    let updatedCount = 0;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("更新标签超时")), 15_000);
    });
    const run = async () => {
      for (const item of items) {
        await daemon.updateAgent!(item.agentId, { labels: item.labels });
        updatedCount += 1;
      }
    };
    await Promise.race([run(), timeout]);
    return { ok: true, updatedCount, error: null };
  } catch (error) {
    return {
      ok: false,
      updatedCount: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (timer) clearTimeout(timer);
    await daemon.close().catch(() => {});
  }
}
