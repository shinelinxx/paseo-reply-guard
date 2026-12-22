import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const guardStateEnum = z.enum([
  "none",
  "unread",
  "watching",
  "checking",
  "needs_reply",
  "not_needed",
  "snoozed",
  "dismissed",
  "error",
]);

export type GuardState = z.infer<typeof guardStateEnum>;

export const agentGuardStatusSchema = z.object({
  agentId: z.string(),
  title: z.string().nullable().default(null),
  state: guardStateEnum,
  reason: z.string().nullable().default(null),
  category: z.string().nullable().default(null),
  recallCount: z.number().int().min(0).default(0),
  turnFinishedAt: z.number().nullable().default(null),
  readAt: z.number().nullable().default(null),
  checkedAt: z.number().nullable().default(null),
  reopenedAt: z.number().nullable().default(null),
  snoozeUntil: z.number().nullable().default(null),
  updatedAt: z.number().nullable().default(null),
});

export type AgentGuardStatus = z.infer<typeof agentGuardStatusSchema>;

export function emptyGuardStatus(agentId: string): AgentGuardStatus {
  return {
    agentId,
    title: null,
    state: "none",
    reason: null,
    category: null,
    recallCount: 0,
    turnFinishedAt: null,
    readAt: null,
    checkedAt: null,
    reopenedAt: null,
    snoozeUntil: null,
    updatedAt: null,
  };
}

export const getAgentGuardRpc = defineRpc({
  name: "reply-guard.get-agent",
  input: z.object({ agentId: z.string().min(1) }),
  output: agentGuardStatusSchema,
});

export const watchAgentGuardSubscription = defineSubscription({
  name: "reply-guard.watch-agent",
  input: z.object({ agentId: z.string().min(1) }),
  event: agentGuardStatusSchema,
});

export const dismissAgentRpc = defineRpc({
  name: "reply-guard.dismiss",
  input: z.object({
    agentId: z.string().min(1),
    reason: z.string().trim().max(80).optional(),
    source: z.enum(["manual", "tab_close"]).optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    status: agentGuardStatusSchema,
  }),
});

export const markUnreadNowRpc = defineRpc({
  name: "reply-guard.mark-unread",
  input: z.object({ agentId: z.string().min(1) }),
  output: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    status: agentGuardStatusSchema,
  }),
});

export const snoozeAgentRpc = defineRpc({
  name: "reply-guard.snooze",
  input: z.object({
    agentId: z.string().min(1),
    minutes: z.number().int().min(1).max(24 * 60),
  }),
  output: z.object({
    ok: z.boolean(),
    status: agentGuardStatusSchema,
  }),
});

export const checkNowRpc = defineRpc({
  name: "reply-guard.check-now",
  input: z.object({
    agentId: z.string().min(1),
    autoMarkUnread: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    status: agentGuardStatusSchema,
  }),
});

export const listTrackedRpc = defineRpc({
  name: "reply-guard.list-tracked",
  input: z.object({}),
  output: z.object({
    items: z.array(agentGuardStatusSchema),
    canMarkUnread: z.boolean(),
  }),
});

export const providerItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  available: z.boolean(),
});

export type ProviderItem = z.infer<typeof providerItemSchema>;

export const modelItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  isDefault: z.boolean().default(false),
});

export type ModelItem = z.infer<typeof modelItemSchema>;

export const listProvidersRpc = defineRpc({
  name: "reply-guard.list-providers",
  input: z.object({}),
  output: z.object({
    providers: z.array(providerItemSchema),
    error: z.string().nullable(),
  }),
});

export const listProviderModelsRpc = defineRpc({
  name: "reply-guard.list-provider-models",
  input: z.object({
    provider: z.string().min(1),
  }),
  output: z.object({
    models: z.array(modelItemSchema),
    error: z.string().nullable(),
  }),
});

export const syncBotAgentsRpc = defineRpc({
  name: "reply-guard.sync-bot-agents",
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    totalBots: z.number().int().min(0),
    updatedCount: z.number().int().min(0),
    error: z.string().nullable(),
  }),
});
