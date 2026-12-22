import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

const readsFileSchema = z.object({
  stops: z.array(
    z.object({
      agentId: z.string(),
      stoppedAt: z.string(),
    }),
  ),
});

function betterPaseoReadsPath(): string {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "plugin-data", "better-paseo", "tasks-reads.json");
}

/**
 * Reads Better Paseo's explicit "Mark as Read" records (`tasks-reads.json`).
 * Better Paseo ONLY writes to this file when the user explicitly clicks
 * "标为已读" (or presses U) on a card — simply opening a chat tab never writes here.
 */
export async function readBetterPaseoExplicitReads(): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  try {
    const raw = await readFile(betterPaseoReadsPath(), "utf8");
    const parsed = readsFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return map;
    for (const entry of parsed.data.stops) {
      const ts = Date.parse(entry.stoppedAt);
      if (Number.isFinite(ts)) {
        const prev = map.get(entry.agentId) ?? 0;
        if (ts > prev) map.set(entry.agentId, ts);
      }
    }
  } catch {
    // Better Paseo may not have created tasks-reads.json yet.
  }
  return map;
}
