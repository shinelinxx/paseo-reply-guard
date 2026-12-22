import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_PROVIDER = "codebuddy-code/deepseek-v4.1-flash";

export const DEFAULT_CLASSIFIER_PROMPT = [
  "你是一个精准的「是否需要用户回复」判定助手。用户刚刚点开看过一个 AI Agent 会话但没有立即回复，请你根据最后几轮对话判断：这个任务现在是否真的在等待用户回复或拍板？",
  "",
  "判定为 needs_reply = true 的情况（满足任一即可）：",
  "1. 助手明确提出了问题、方案选项（如 A/B）、设计取舍或澄清请求，等待用户选择或回答。",
  "2. 助手给出了待执行的计划、修改方案、命令、安装/发布/写操作确认，明确在等用户说「确认/继续/执行」。",
  "3. 助手卡在缺少信息、缺少权限、需要用户手动操作（如登录、授权、提供 ID/截图）后才能继续。",
  "4. 任务明显处于半途，助手汇报了阶段进展并明确询问下一步指示。",
  "",
  "判定为 needs_reply = false 的情况：",
  "1. 一次性问答、调研、分析、代码解释已经给出完整结论，用户看完就结束了。",
  "2. 任务已经完整交付并验证通过（如已修复、已安装启动、已推送完成、已查清原因并给出结论）。",
  "3. 助手虽然在末尾附带了礼貌性客套话（如「如果有其他问题随时告诉我」「需要进一步优化可以说」）或泛泛的推荐追问（FollowUps），但当前用户的原始诉求已经闭环。",
  "",
  "请严格只输出一行合法 JSON，不要包含 Markdown 代码块、解释或多余文字：",
  "{\"needs_reply\": true或false, \"category\": \"question|decision|approval|next_step|done|info_only\", \"reason\": \"15字以内简短中文原因\"}",
].join("\n");

export const replyGuardSettingsSchema = z.object({
  enabled: z.boolean().catch(true),
  graceMinutes: z.number().int().min(1).max(180).catch(10),
  provider: z.string().trim().max(200).catch(DEFAULT_PROVIDER),
  sendNotification: z.boolean().catch(true),
  dismissOnTabClose: z.boolean().catch(true),
  respectBetterPaseoMarkRead: z.boolean().catch(true),
  includePersonalAssistantsInTasks: z.boolean().catch(true),
  skipSubagents: z.boolean().catch(true),
  skipImAgents: z.boolean().catch(true),
  skipScheduleAgents: z.boolean().catch(true),
  customPrompt: z.string().trim().max(4000).catch(DEFAULT_CLASSIFIER_PROMPT),
});

export type ReplyGuardSettings = z.output<typeof replyGuardSettingsSchema>;

export const DEFAULT_REPLY_GUARD_SETTINGS: ReplyGuardSettings =
  replyGuardSettingsSchema.parse({});

export const replyGuardSettings = defineSettings({
  id: "config",
  scope: "host",
  version: 3,
  schema: replyGuardSettingsSchema,
  migrate(values) {
    if (values && typeof values === "object" && !Array.isArray(values)) {
      return {
        dismissOnTabClose: true,
        respectBetterPaseoMarkRead: true,
        includePersonalAssistantsInTasks: true,
        ...(values as Record<string, unknown>),
      };
    }
    return values;
  },
});
