import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const HOST_MODULES = [
  "@getpaseo/client/internal/daemon-client",
  "@getpaseo/server/daemon-control",
  "ws",
] as const;

const UNREAD_TIMEOUT_MS = 10_000;

interface HostDaemonClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  markAgentUnread?(agentId: string): Promise<void>;
  updateAgent?(agentId: string, updates: { name?: string; labels?: Record<string, string> }): Promise<void>;
}

function socketTarget(listen: string): { url: string; socketPath?: string } | null {
  if (listen.startsWith("unix://") || listen.startsWith("/")) {
    const socketPath = listen.replace(/^unix:\/\//, "");
    return { url: `ws+unix://${socketPath}:/ws`, socketPath };
  }
  if (/^[^/\s]+:\d+$/.test(listen)) return { url: `ws://${listen}/ws` };
  return null;
}

/** Whether this daemon host exposes the internal client modules needed for `markAgentUnread`. */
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
    const listen = (await control.readDaemonInstance(home))?.listen;
    if (typeof listen !== "string" || !listen.trim()) return null;
    const target = socketTarget(listen.trim());
    if (!target) return null;
    const WebSocketCtor = ws.default ?? ws.WebSocket;
    const client: HostDaemonClient = new clientModule.DaemonClient({
      url: target.url,
      clientId: "cid_reply_guard",
      clientType: "cli",
      localCredential: () => control.readLocalCredentialForTarget(home, listen) ?? undefined,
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
    } catch {
      await client.close().catch(() => {});
      return null;
    }
    return client;
  } catch {
    return null;
  }
}

/**
 * Calls Paseo daemon's `markAgentUnread(agentId)` so the agent bounces back
 * into Paseo's unread state and Better Paseo's "待查看" (Review) column.
 */
export async function markAgentUnreadOnHost(
  agentId: string,
): Promise<{ ok: boolean; error: string | null }> {
  const daemon = await connectHostDaemon();
  if (!daemon) {
    return { ok: false, error: "无法连接本地 Paseo daemon" };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (typeof daemon.markAgentUnread !== "function") {
      return { ok: false, error: "当前 Paseo 版本不支持 markAgentUnread" };
    }
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("标回未读超时")), UNREAD_TIMEOUT_MS);
    });
    await Promise.race([daemon.markAgentUnread(agentId), timeout]);
    return { ok: true, error: null };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (timer) clearTimeout(timer);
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
