import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import {
  listProviderModelsRpc,
  listProvidersRpc,
  listTrackedRpc,
  syncBotAgentsRpc,
  type AgentGuardStatus,
  type ModelItem,
  type ProviderItem,
} from "../shared/contracts";
import { replyGuardSettings, type ReplyGuardSettings } from "../shared/settings";

function stateLabel(item: AgentGuardStatus): string {
  const count = item.recallCount > 1 ? ` ×${item.recallCount}` : "";
  switch (item.state) {
    case "needs_reply":
      return `需回复（已推回未读${count}）`;
    case "not_needed":
      return "无需回复";
    case "watching":
      return item.recallCount > 0 ? "二次点开观察中" : "静默观察中";
    case "unread":
      return "未读";
    case "checking":
      return "AI 判定中";
    case "snoozed":
      return "已延后";
    case "dismissed":
      return "已停止召回";
    case "error":
      return "异常";
    default:
      return "空闲";
  }
}

function formatTime(ts: number | null): string {
  if (!ts) return "-";
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

function parseProviderSpec(spec: string): { provider: string; model: string } {
  const trimmed = spec.trim();
  if (!trimmed) return { provider: "", model: "" };
  const slash = trimmed.indexOf("/");
  if (slash === -1) return { provider: trimmed, model: "" };
  return {
    provider: trimmed.slice(0, slash).trim(),
    model: trimmed.slice(slash + 1).trim(),
  };
}

function composeProviderSpec(provider: string, model: string): string {
  const p = provider.trim();
  const m = model.trim();
  if (!p) return "";
  return m ? `${p}/${m}` : p;
}

export function ReplyGuardSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(replyGuardSettings);
  const listTracked = useRpc(listTrackedRpc);
  const listProviders = useRpc(listProvidersRpc);
  const listProviderModels = useRpc(listProviderModelsRpc);
  const syncBotAgents = useRpc(syncBotAgentsRpc);

  const [draft, setDraft] = useState<ReplyGuardSettings | null>(null);
  const [graceText, setGraceText] = useState("10");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [syncingBots, setSyncingBots] = useState(false);
  const [botSyncMsg, setBotSyncMsg] = useState<string | null>(null);
  const [tracked, setTracked] = useState<AgentGuardStatus[]>([]);
  const [canMarkUnread, setCanMarkUnread] = useState<boolean | null>(null);

  // Live-fetched Provider / Model catalog state
  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [providerOpen, setProviderOpen] = useState(false);

  const [models, setModels] = useState<ModelItem[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState("");

  useEffect(() => {
    if (settings.status === "ready") {
      setDraft(settings.values);
      setGraceText(String(settings.values.graceMinutes));
    }
  }, [settings.status, settings.status === "ready" ? settings.revision : ""]);

  const selectedSpec = useMemo(
    () => parseProviderSpec(draft?.provider ?? ""),
    [draft?.provider],
  );

  const fetchProviders = useCallback(async () => {
    setLoadingProviders(true);
    setProvidersError(null);
    try {
      const res = await listProviders({});
      setProviders(res.providers);
      if (res.error) setProvidersError(res.error);
    } catch (error) {
      setProvidersError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingProviders(false);
    }
  }, [listProviders]);

  const fetchModels = useCallback(
    async (providerId: string) => {
      if (!providerId) {
        setModels([]);
        setModelsError(null);
        return;
      }
      setLoadingModels(true);
      setModelsError(null);
      try {
        const res = await listProviderModels({ provider: providerId });
        setModels(res.models);
        if (res.error) setModelsError(res.error);
      } catch (error) {
        setModels([]);
        setModelsError(error instanceof Error ? error.message : String(error));
      } finally {
        setLoadingModels(false);
      }
    },
    [listProviderModels],
  );

  useEffect(() => {
    void fetchProviders();
  }, [fetchProviders]);

  useEffect(() => {
    void fetchModels(selectedSpec.provider);
  }, [selectedSpec.provider, fetchModels]);

  const refreshTracked = useCallback(async () => {
    try {
      const res = await listTracked({});
      setTracked(res.items);
      setCanMarkUnread(res.canMarkUnread);
    } catch {
      // Ignore transient RPC errors.
    }
  }, [listTracked]);

  useEffect(() => {
    void refreshTracked();
  }, [refreshTracked]);

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) => m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q),
    );
  }, [models, modelQuery]);

  const selectedProviderObj = useMemo(
    () => providers.find((p) => p.id === selectedSpec.provider) ?? null,
    [providers, selectedSpec.provider],
  );

  const selectedModelObj = useMemo(
    () => models.find((m) => m.id === selectedSpec.model) ?? null,
    [models, selectedSpec.model],
  );

  const styles = useMemo(() => {
    const c = theme.colors;
    return {
      root: { flex: 1, backgroundColor: c.surface0 },
      content: { padding: layout.compact ? 16 : 24, gap: 16 },
      heading: {
        color: c.foreground,
        fontSize: theme.fontSize?.xl ?? 18,
        fontWeight: "600" as const,
      },
      subtitle: {
        color: c.foregroundMuted,
        fontSize: theme.fontSize?.sm ?? 13,
      },
      card: {
        backgroundColor: c.surface1,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 10,
        padding: 14,
        gap: 12,
      },
      row: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 12,
      },
      label: {
        color: c.foreground,
        fontSize: theme.fontSize?.base ?? 14,
        fontWeight: "500" as const,
      },
      hint: {
        color: c.foregroundMuted,
        fontSize: theme.fontSize?.sm ?? 12,
      },
      input: {
        backgroundColor: c.surface0,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        color: c.foreground,
        fontSize: theme.fontSize?.base ?? 14,
      },
      selectTrigger: {
        backgroundColor: c.surface0,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 12,
        paddingVertical: 10,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 10,
      },
      selectLeft: {
        flex: 1,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
      },
      dropdownPanel: {
        backgroundColor: c.surface0,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 8,
        overflow: "hidden" as const,
      },
      dropdownList: {
        maxHeight: 240,
      },
      dropdownOption: {
        paddingHorizontal: 12,
        paddingVertical: 9,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 8,
        borderTopColor: c.border,
        borderTopWidth: 1,
      },
      dropdownOptionSelected: {
        backgroundColor: c.surface2,
      },
      smallBtn: {
        backgroundColor: c.surface2,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 5,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 5,
      },
      smallBtnText: {
        color: c.foreground,
        fontSize: theme.fontSize?.sm ?? 12,
      },
      textarea: {
        backgroundColor: c.surface0,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 10,
        color: c.foreground,
        fontSize: theme.fontSize?.sm ?? 13,
        minHeight: 160,
        textAlignVertical: "top" as const,
      },
      actions: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 10,
      },
      primaryBtn: {
        backgroundColor: c.accent,
        paddingHorizontal: 16,
        paddingVertical: 9,
        borderRadius: 8,
      },
      primaryBtnText: {
        color: c.accentForeground,
        fontSize: theme.fontSize?.base ?? 14,
        fontWeight: "600" as const,
      },
      secondaryBtn: {
        backgroundColor: c.surface2,
        borderColor: c.border,
        borderWidth: 1,
        paddingHorizontal: 14,
        paddingVertical: 9,
        borderRadius: 8,
      },
      secondaryBtnText: {
        color: c.foreground,
        fontSize: theme.fontSize?.base ?? 14,
      },
      recordRow: {
        borderTopColor: c.border,
        borderTopWidth: 1,
        paddingTop: 10,
        gap: 3,
      },
      statusText: { color: c.statusSuccess, fontSize: theme.fontSize?.sm ?? 13 },
      errorText: { color: c.statusDanger, fontSize: theme.fontSize?.sm ?? 13 },
    };
  }, [theme, layout.compact]);

  if (settings.status === "loading" || !draft) {
    return (
      <View style={[styles.root, { padding: 24 }]}>
        <Text style={styles.subtitle}>正在加载配置…</Text>
      </View>
    );
  }

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <View style={[styles.root, { padding: 24, gap: 12 }]}>
        <Text style={styles.errorText}>配置加载失败：{settings.error}</Text>
        <Pressable
          accessibilityRole="button"
          style={styles.secondaryBtn}
          onPress={() => void settings.reset()}
        >
          <Text style={styles.secondaryBtnText}>重置为默认配置</Text>
        </Pressable>
      </View>
    );
  }

  const handleSelectProvider = (providerId: string) => {
    setProviderOpen(false);
    setModelOpen(false);
    setModelQuery("");
    if (!providerId) {
      setDraft({ ...draft, provider: "" });
      return;
    }
    if (providerId === selectedSpec.provider) return;
    // Keep provider ID and let user pick model (or use provider default).
    setDraft({ ...draft, provider: providerId });
  };

  const handleSelectModel = (modelId: string) => {
    setModelOpen(false);
    setModelQuery("");
    setDraft({
      ...draft,
      provider: composeProviderSpec(selectedSpec.provider, modelId),
    });
  };

  const handleSave = async () => {
    setStatusMsg(null);
    const parsedGrace = Number.parseInt(graceText.replace(/[^\d]/g, ""), 10);
    const clampedGrace = Number.isNaN(parsedGrace)
      ? draft.graceMinutes
      : Math.min(180, Math.max(1, parsedGrace));
    const nextDraft: ReplyGuardSettings = { ...draft, graceMinutes: clampedGrace };
    setDraft(nextDraft);
    setGraceText(String(clampedGrace));
    const ok = await settings.save(nextDraft, settings.revision);
    if (ok) {
      setStatusMsg("配置已保存，实时生效");
    }
  };

  const handleReset = async () => {
    setStatusMsg(null);
    const ok = await settings.reset();
    if (ok) {
      setStatusMsg("已恢复默认配置");
    }
  };

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={{ gap: 4 }}>
        <Text style={styles.heading}>回复哨兵（Reply Guard）</Text>
        <Text style={styles.subtitle}>
          Better Paseo 零重合伴侣：点开看过却久未回复时用本地快模型判定；确需回复会自动推回 Better Paseo「待查看」，二次点开忘回也会复用判定持续召回（0 额外 Token），直到你回复、归档、关闭 Tab 或明确标为已读。
        </Text>
        {canMarkUnread === false ? (
          <Text style={styles.errorText}>
            提示：当前主机未检测到 daemon markAgentUnread 接口，仅支持胶囊展示与桌面提醒。
          </Text>
        ) : null}
      </View>

      <View style={styles.card}>
        <View style={styles.row}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.label}>启用自动观察与 AI 判定</Text>
            <Text style={styles.hint}>关闭后仍可使用聊天输入框上方的「稍后再回」手动胶囊</Text>
          </View>
          <Switch
            value={draft.enabled}
            onValueChange={(enabled) => setDraft({ ...draft, enabled })}
          />
        </View>

        <View style={styles.row}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.label}>弹回待查看时发送桌面提醒</Text>
            <Text style={styles.hint}>你正在当前会话页面时 Paseo 会自动抑制弹窗不打扰</Text>
          </View>
          <Switch
            value={draft.sendNotification}
            onValueChange={(sendNotification) => setDraft({ ...draft, sendNotification })}
          />
        </View>

        <View style={styles.row}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.label}>关闭会话 Tab 时停止召回</Text>
            <Text style={styles.hint}>仅切换 Tab 不影响召回；明确点击 × 关闭该会话 Tab 后不再拉回</Text>
          </View>
          <Switch
            value={draft.dismissOnTabClose}
            onValueChange={(dismissOnTabClose) => setDraft({ ...draft, dismissOnTabClose })}
          />
        </View>

        <View style={styles.row}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.label}>联动 Better Paseo「标为已读」停止召回</Text>
            <Text style={styles.hint}>在 Better Paseo 看板点击「标为已读」或按 U 键后，不再重复拉回</Text>
          </View>
          <Switch
            value={draft.respectBetterPaseoMarkRead}
            onValueChange={(respectBetterPaseoMarkRead) =>
              setDraft({ ...draft, respectBetterPaseoMarkRead })
            }
          />
        </View>

        <View style={{ gap: 8 }}>
          <View style={styles.row}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.label}>将个人助手（Bots）对话纳入 Better Paseo 任务看板</Text>
              <Text style={styles.hint}>
                自动为非后台的个人助手主对话补打兼容标签，使其正常显示在 Tasks 看板中并享受防漏召回
              </Text>
            </View>
            <Switch
              value={draft.includePersonalAssistantsInTasks}
              onValueChange={(includePersonalAssistantsInTasks) =>
                setDraft({ ...draft, includePersonalAssistantsInTasks })
              }
            />
          </View>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              style={styles.smallBtn}
              disabled={syncingBots}
              onPress={() => {
                setSyncingBots(true);
                setBotSyncMsg(null);
                void syncBotAgents({})
                  .then((res) => {
                    if (res.ok) {
                      setBotSyncMsg(
                        res.updatedCount > 0
                          ? `已同步 ${res.updatedCount} 条个人助手会话（共检测到 ${res.totalBots} 条）`
                          : `全部 ${res.totalBots} 条个人助手会话均已纳入看板`,
                      );
                    } else {
                      setBotSyncMsg(`同步失败：${res.error ?? "未知错误"}`);
                    }
                  })
                  .catch((err) => {
                    setBotSyncMsg(err instanceof Error ? err.message : String(err));
                  })
                  .finally(() => setSyncingBots(false));
              }}
            >
              <Icon name="RefreshCw" size={12} color={theme.colors.foreground} />
              <Text style={styles.smallBtnText}>
                {syncingBots ? "同步中…" : "立即同步已有个人助手会话"}
              </Text>
            </Pressable>
            {botSyncMsg ? <Text style={styles.hint}>{botSyncMsg}</Text> : null}
          </View>
        </View>

        <View style={styles.row}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.label}>跳过子会话（Advisor / Subagent）</Text>
            <Text style={styles.hint}>仅监控顶层交互会话</Text>
          </View>
          <Switch
            value={draft.skipSubagents}
            onValueChange={(skipSubagents) => setDraft({ ...draft, skipSubagents })}
          />
        </View>

        <View style={styles.row}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.label}>跳过 IM 绑定会话</Text>
            <Text style={styles.hint}>忽略带 im/connection 或 im/conversation 标签的会话</Text>
          </View>
          <Switch
            value={draft.skipImAgents}
            onValueChange={(skipImAgents) => setDraft({ ...draft, skipImAgents })}
          />
        </View>

        <View style={styles.row}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.label}>跳过定时任务 / 无人发起会话</Text>
            <Text style={styles.hint}>忽略 Schedule 及无用户提问的后台触发轮次</Text>
          </View>
          <Switch
            value={draft.skipScheduleAgents}
            onValueChange={(skipScheduleAgents) => setDraft({ ...draft, skipScheduleAgents })}
          />
        </View>
      </View>

      <View style={styles.card}>
        <View style={{ gap: 6 }}>
          <Text style={styles.label}>静默观察时长（分钟，1~180）</Text>
          <Text style={styles.hint}>
            首次点开后超过该时长触发 AI 判定；已确认需回复的任务二次点开忘回后，同样在间隔该时长后直接再次召回
          </Text>
          <TextInput
            style={styles.input}
            value={graceText}
            onChangeText={setGraceText}
            keyboardType="numeric"
            placeholder="10"
            placeholderTextColor={theme.colors.foregroundMuted}
          />
        </View>

        {/* Live-fetched Provider Picker */}
        <View style={{ gap: 6 }}>
          <View style={styles.row}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.label}>AI 判定服务商（本地 Provider）</Text>
              <Text style={styles.hint}>实时拉取当前主机已登录可用的本地 Provider</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              style={styles.smallBtn}
              disabled={loadingProviders}
              onPress={() => {
                void fetchProviders();
                if (selectedSpec.provider) void fetchModels(selectedSpec.provider);
              }}
            >
              <Icon name="RefreshCw" size={12} color={theme.colors.foreground} />
              <Text style={styles.smallBtnText}>
                {loadingProviders ? "拉取中…" : "拉取模型"}
              </Text>
            </Pressable>
          </View>

          <Pressable
            accessibilityRole="button"
            style={styles.selectTrigger}
            onPress={() => {
              setProviderOpen((prev) => !prev);
              setModelOpen(false);
            }}
          >
            <View style={styles.selectLeft}>
              {selectedSpec.provider ? (
                <ProviderIcon provider={selectedSpec.provider} size={16} />
              ) : (
                <Icon name="Sparkles" size={16} color={theme.colors.foregroundMuted} />
              )}
              <Text style={styles.label}>
                {selectedSpec.provider
                  ? selectedProviderObj?.label || selectedSpec.provider
                  : "自动选择可用快模型"}
              </Text>
              {selectedSpec.provider && selectedProviderObj && !selectedProviderObj.available ? (
                <Text style={styles.errorText}>（当前不可用）</Text>
              ) : null}
            </View>
            <Icon
              name={providerOpen ? "ChevronUp" : "ChevronDown"}
              size={14}
              color={theme.colors.foregroundMuted}
            />
          </Pressable>

          {providersError ? (
            <Text style={styles.errorText}>拉取服务商失败：{providersError}</Text>
          ) : null}

          {providerOpen ? (
            <View style={styles.dropdownPanel}>
              <ScrollView style={styles.dropdownList} nestedScrollEnabled>
                <Pressable
                  accessibilityRole="button"
                  style={[
                    styles.dropdownOption,
                    { borderTopWidth: 0 },
                    !selectedSpec.provider ? styles.dropdownOptionSelected : null,
                  ]}
                  onPress={() => handleSelectProvider("")}
                >
                  <View style={styles.selectLeft}>
                    <Icon name="Sparkles" size={15} color={theme.colors.foregroundMuted} />
                    <View>
                      <Text style={styles.label}>自动选择可用快模型</Text>
                      <Text style={styles.hint}>按 codebuddy-code → antigravity → codex 自动回退</Text>
                    </View>
                  </View>
                  {!selectedSpec.provider ? (
                    <Icon name="Check" size={14} color={theme.colors.accent} />
                  ) : null}
                </Pressable>

                {providers.map((item) => {
                  const isSelected = selectedSpec.provider === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      style={[
                        styles.dropdownOption,
                        isSelected ? styles.dropdownOptionSelected : null,
                      ]}
                      onPress={() => handleSelectProvider(item.id)}
                    >
                      <View style={styles.selectLeft}>
                        <ProviderIcon provider={item.id} size={16} />
                        <View style={{ flex: 1 }}>
                          <Text
                            style={[
                              styles.label,
                              !item.available ? { color: theme.colors.foregroundMuted } : null,
                            ]}
                          >
                            {item.label}
                          </Text>
                          <Text style={styles.hint}>
                            {item.id} · {item.available ? "可用" : "未就绪"}
                          </Text>
                        </View>
                      </View>
                      {isSelected ? (
                        <Icon name="Check" size={14} color={theme.colors.accent} />
                      ) : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}
        </View>

        {/* Live-fetched Searchable Model Picker */}
        {selectedSpec.provider ? (
          <View style={{ gap: 6 }}>
            <View style={styles.row}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.label}>AI 判定模型</Text>
                <Text style={styles.hint}>
                  {loadingModels
                    ? "正在拉取该服务商的模型列表…"
                    : models.length > 0
                      ? `已拉取 ${models.length} 个模型，推荐选 Flash / Mini 等轻量快模型`
                      : "未拉取到模型列表，将使用该服务商默认模型"}
                </Text>
              </View>
            </View>

            <Pressable
              accessibilityRole="button"
              style={styles.selectTrigger}
              onPress={() => {
                setModelOpen((prev) => !prev);
                setProviderOpen(false);
              }}
            >
              <View style={{ flex: 1, gap: 1 }}>
                <Text style={styles.label}>
                  {selectedSpec.model
                    ? selectedModelObj?.label || selectedSpec.model
                    : "使用该服务商默认模型"}
                </Text>
                {selectedSpec.model ? (
                  <Text style={styles.hint}>{selectedSpec.model}</Text>
                ) : null}
              </View>
              <Icon
                name={modelOpen ? "ChevronUp" : "ChevronDown"}
                size={14}
                color={theme.colors.foregroundMuted}
              />
            </Pressable>

            {modelsError ? (
              <Text style={styles.errorText}>拉取模型列表失败：{modelsError}</Text>
            ) : null}

            {modelOpen ? (
              <View style={styles.dropdownPanel}>
                <View style={{ padding: 8, borderBottomColor: theme.colors.border, borderBottomWidth: 1 }}>
                  <TextInput
                    style={styles.input}
                    value={modelQuery}
                    onChangeText={setModelQuery}
                    placeholder="搜索模型（如 flash / deepseek / gemini / mini）…"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>

                <ScrollView style={styles.dropdownList} nestedScrollEnabled>
                  <Pressable
                    accessibilityRole="button"
                    style={[
                      styles.dropdownOption,
                      { borderTopWidth: 0 },
                      !selectedSpec.model ? styles.dropdownOptionSelected : null,
                    ]}
                    onPress={() => handleSelectModel("")}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.label}>使用该服务商默认模型</Text>
                      <Text style={styles.hint}>不指定具体模型 ID</Text>
                    </View>
                    {!selectedSpec.model ? (
                      <Icon name="Check" size={14} color={theme.colors.accent} />
                    ) : null}
                  </Pressable>

                  {filteredModels.map((model) => {
                    const isSelected = selectedSpec.model === model.id;
                    return (
                      <Pressable
                        key={model.id}
                        accessibilityRole="button"
                        style={[
                          styles.dropdownOption,
                          isSelected ? styles.dropdownOptionSelected : null,
                        ]}
                        onPress={() => handleSelectModel(model.id)}
                      >
                        <View style={{ flex: 1, gap: 1 }}>
                          <Text style={styles.label}>
                            {model.label}
                            {model.isDefault ? "（默认）" : ""}
                          </Text>
                          <Text style={styles.hint}>{model.id}</Text>
                        </View>
                        {isSelected ? (
                          <Icon name="Check" size={14} color={theme.colors.accent} />
                        ) : null}
                      </Pressable>
                    );
                  })}

                  {filteredModels.length === 0 && !loadingModels ? (
                    <View style={{ padding: 12 }}>
                      <Text style={styles.hint}>没有匹配的模型</Text>
                    </View>
                  ) : null}
                </ScrollView>
              </View>
            ) : null}
          </View>
        ) : null}

        <View style={{ gap: 6 }}>
          <Text style={styles.label}>判定准则 Prompt</Text>
          <Text style={styles.hint}>
            可按你的工作习惯调整哪些结尾算「需要回复」、哪些算「已完结放行」
          </Text>
          <TextInput
            style={styles.textarea}
            value={draft.customPrompt}
            onChangeText={(customPrompt) => setDraft({ ...draft, customPrompt })}
            multiline
          />
        </View>
      </View>

      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          style={styles.primaryBtn}
          disabled={settings.saving}
          onPress={() => void handleSave()}
        >
          <Text style={styles.primaryBtnText}>{settings.saving ? "保存中…" : "保存配置"}</Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          style={styles.secondaryBtn}
          disabled={settings.saving}
          onPress={() => void handleReset()}
        >
          <Text style={styles.secondaryBtnText}>恢复默认</Text>
        </Pressable>
      </View>

      {statusMsg ? <Text style={styles.statusText}>{statusMsg}</Text> : null}
      {settings.saveError ? <Text style={styles.errorText}>{settings.saveError}</Text> : null}

      <View style={styles.card}>
        <View style={styles.row}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.label}>最近观察与 AI 判定记录</Text>
            <Text style={styles.hint}>方便复盘 AI 判定准确度与召回次数（最多展示最近 30 条）</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryBtn}
            onPress={() => void refreshTracked()}
          >
            <Text style={styles.secondaryBtnText}>刷新</Text>
          </Pressable>
        </View>

        {tracked.length === 0 ? (
          <Text style={styles.hint}>暂无记录。后续你打开看过但未回复的会话会出现在这里。</Text>
        ) : (
          tracked.map((item) => (
            <View key={item.agentId} style={styles.recordRow}>
              <Text style={styles.label}>{item.title || item.agentId}</Text>
              <Text style={styles.hint}>
                {stateLabel(item)} · {formatTime(item.updatedAt ?? item.turnFinishedAt)}
              </Text>
              {item.reason ? <Text style={styles.hint}>原因：{item.reason}</Text> : null}
            </View>
          ))
        )}
      </View>
    </ScrollView>
  );
}
