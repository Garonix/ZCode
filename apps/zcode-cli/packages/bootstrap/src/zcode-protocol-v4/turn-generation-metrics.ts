import {
  getModelUsageTotalTokens,
  type ModelNetworkStatusPayload,
  type ModelUsage,
} from "@zcode/contracts";
import type { TurnHeaderRow, TurnMetrics } from "@zcode/shared/zcode-protocol-v4";

export interface PersistedStepGenerationMetrics {
  durationMs: number;
  timeToFirstContentMs?: number;
  usage?: ModelUsage;
}

export interface TurnGenerationMetricsPatch {
  firstContentLatencyMs?: number;
  generationDurationMs?: number;
  generationOutputTokens?: number;
  turnMetrics?: TurnMetrics;
}

export interface TurnNetworkMetricsResult {
  patch: TurnGenerationMetricsPatch;
  recordedUsage: boolean;
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function roundedNonNegative(value: unknown): number | undefined {
  const num = finiteNonNegative(value);
  return num !== undefined ? Math.round(num) : undefined;
}

export function hasPositiveModelUsage(usage?: ModelUsage): boolean {
  if (!usage) return false;
  return (
    (roundedNonNegative(usage.totalTokens) ?? 0) > 0 ||
    (roundedNonNegative(usage.inputTokens) ?? 0) > 0 ||
    (roundedNonNegative(usage.outputTokens) ?? 0) > 0 ||
    (roundedNonNegative(usage.cacheReadTokens) ?? 0) > 0 ||
    (roundedNonNegative(usage.cacheWriteTokens) ?? 0) > 0 ||
    (roundedNonNegative(usage.reasoningTokens) ?? 0) > 0
  );
}

function baseTurnMetrics(existing?: TurnMetrics): TurnMetrics {
  return {
    totalTokens: existing?.totalTokens ?? 0,
    inputTokens: existing?.inputTokens ?? 0,
    outputTokens: existing?.outputTokens ?? 0,
    modelRequestCount: existing?.modelRequestCount ?? 0,
    ...(existing?.cacheReadTokens !== undefined
      ? { cacheReadTokens: existing.cacheReadTokens }
      : {}),
    ...(existing?.cacheWriteTokens !== undefined
      ? { cacheWriteTokens: existing.cacheWriteTokens }
      : {}),
    ...(existing?.reasoningTokens !== undefined
      ? { reasoningTokens: existing.reasoningTokens }
      : {}),
    ...(existing?.firstContentLatencyMs !== undefined
      ? { firstContentLatencyMs: existing.firstContentLatencyMs }
      : {}),
    ...(existing?.generationDurationMs !== undefined
      ? { generationDurationMs: existing.generationDurationMs }
      : {}),
    ...(existing?.timedOutputTokens !== undefined
      ? { timedOutputTokens: existing.timedOutputTokens }
      : {}),
  };
}

function addUsageToTurnMetrics(existing: TurnMetrics | undefined, usage: ModelUsage): TurnMetrics {
  const base = baseTurnMetrics(existing);
  const inputTokens = roundedNonNegative(usage.inputTokens) ?? 0;
  const outputTokens = roundedNonNegative(usage.outputTokens) ?? 0;
  const cacheReadTokens = roundedNonNegative(usage.cacheReadTokens);
  const cacheWriteTokens = roundedNonNegative(usage.cacheWriteTokens);
  const reasoningTokens = roundedNonNegative(usage.reasoningTokens);
  const stepTotalTokens = Math.max(
    0,
    Math.round(
      getModelUsageTotalTokens({
        totalTokens: roundedNonNegative(usage.totalTokens),
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        reasoningTokens,
      }),
    ),
  );
  return {
    ...base,
    totalTokens: base.totalTokens + stepTotalTokens,
    inputTokens: base.inputTokens + inputTokens,
    outputTokens: base.outputTokens + outputTokens,
    modelRequestCount: base.modelRequestCount + 1,
    ...(base.cacheReadTokens !== undefined || cacheReadTokens !== undefined
      ? { cacheReadTokens: (base.cacheReadTokens ?? 0) + (cacheReadTokens ?? 0) }
      : {}),
    ...(base.cacheWriteTokens !== undefined || cacheWriteTokens !== undefined
      ? { cacheWriteTokens: (base.cacheWriteTokens ?? 0) + (cacheWriteTokens ?? 0) }
      : {}),
    ...(base.reasoningTokens !== undefined || reasoningTokens !== undefined
      ? { reasoningTokens: (base.reasoningTokens ?? 0) + (reasoningTokens ?? 0) }
      : {}),
  };
}

/**
 * 从主轮网络事件（已完成请求、带用量失败重试、及冷恢复合成请求）累计复合 turn 指标与旧兼容字段。
 * token 账本与 TTFT / 测速分母解耦：无 TTFT 的步骤或失败重试仍计入 totalTokens，不污染 TPS。
 */
export function applyTurnNetworkMetricsToHeader(
  headerRow: TurnHeaderRow,
  payload: ModelNetworkStatusPayload,
): TurnNetworkMetricsResult | null {
  if (
    (payload.querySource !== undefined && payload.querySource !== "main_turn") ||
    (payload.type !== "model_request_completed" && payload.type !== "model_request_failed")
  ) {
    return null;
  }

  let nextMetrics = headerRow.turnMetrics;
  let metricsChanged = false;
  const patch: TurnGenerationMetricsPatch = {};

  const recordedUsage = hasPositiveModelUsage(payload.usage);
  if (recordedUsage && payload.usage) {
    nextMetrics = addUsageToTurnMetrics(nextMetrics, payload.usage);
    metricsChanged = true;
  }

  if (payload.type === "model_request_completed") {
    const timeToFirstContentMs = finiteNonNegative(payload.timeToFirstContentMs);
    if (timeToFirstContentMs !== undefined) {
      if (headerRow.firstContentLatencyMs === undefined) {
        patch.firstContentLatencyMs = timeToFirstContentMs;
      }
      if (nextMetrics?.firstContentLatencyMs === undefined) {
        nextMetrics = { ...baseTurnMetrics(nextMetrics), firstContentLatencyMs: timeToFirstContentMs };
        metricsChanged = true;
      }

      const durationMs = finiteNonNegative(payload.durationMs);
      const rawOutputTokens = finiteNonNegative(payload.usage?.outputTokens);
      if (
        durationMs !== undefined &&
        durationMs > timeToFirstContentMs &&
        rawOutputTokens !== undefined
      ) {
        const genDelta = durationMs - timeToFirstContentMs;
        const outDelta = Math.round(rawOutputTokens);
        patch.generationDurationMs = (headerRow.generationDurationMs ?? 0) + genDelta;
        patch.generationOutputTokens = (headerRow.generationOutputTokens ?? 0) + outDelta;
        const base = baseTurnMetrics(nextMetrics);
        nextMetrics = {
          ...base,
          generationDurationMs: (base.generationDurationMs ?? 0) + genDelta,
          timedOutputTokens: (base.timedOutputTokens ?? 0) + outDelta,
        };
        metricsChanged = true;
      }
    }
  }

  if (metricsChanged && nextMetrics) {
    patch.turnMetrics = nextMetrics;
  }

  if (Object.keys(patch).length === 0) return null;
  return { patch, recordedUsage };
}

/**
 * 兜底：若当前步骤未经过 model_request_completed 记录用量（例如旧单元测试或无网络事件路径），
 * 从主轮 ModelComplete 补记 turnMetrics token 账本；忽略冷恢复生成的全 0 占位 usage。
 */
export function applyTurnCompleteUsageToHeader(
  headerRow: TurnHeaderRow,
  usage?: ModelUsage,
): TurnGenerationMetricsPatch | null {
  if (!usage || !hasPositiveModelUsage(usage)) return null;
  return {
    turnMetrics: addUsageToTurnMetrics(headerRow.turnMetrics, usage),
  };
}

function parsePersistedTokenUsageInfo(tokens: unknown): ModelUsage | undefined {
  if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)) return undefined;
  const record = tokens as Record<string, unknown>;
  const cache =
    record.cache && typeof record.cache === "object" && !Array.isArray(record.cache)
      ? (record.cache as Record<string, unknown>)
      : undefined;
  const usage: ModelUsage = {
    ...(roundedNonNegative(record.total) !== undefined
      ? { totalTokens: roundedNonNegative(record.total) }
      : {}),
    ...(roundedNonNegative(record.input) !== undefined
      ? { inputTokens: roundedNonNegative(record.input) }
      : {}),
    ...(roundedNonNegative(record.output) !== undefined
      ? { outputTokens: roundedNonNegative(record.output) }
      : {}),
    ...(roundedNonNegative(record.reasoning) !== undefined
      ? { reasoningTokens: roundedNonNegative(record.reasoning) }
      : {}),
    ...(roundedNonNegative(cache?.read) !== undefined
      ? { cacheReadTokens: roundedNonNegative(cache?.read) }
      : {}),
    ...(roundedNonNegative(cache?.write) !== undefined
      ? { cacheWriteTokens: roundedNonNegative(cache?.write) }
      : {}),
  };
  return hasPositiveModelUsage(usage) ? usage : undefined;
}

/**
 * 从 transcript assistant.info.metadata 读取持久化的 step 生成指标；
 * 对缺少 generationMetrics 的旧历史会话，若存在 assistant.info.tokens 则只还原 token 用量，不伪造延迟或速度。
 */
export function parsePersistedStepGenerationMetrics(
  metadata: unknown,
  fallbackTokens?: unknown,
): PersistedStepGenerationMetrics | null {
  const tokenUsage = parsePersistedTokenUsageInfo(fallbackTokens);
  const raw =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>).generationMetrics
      : undefined;

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return tokenUsage ? { durationMs: 0, usage: tokenUsage } : null;
  }

  const record = raw as Record<string, unknown>;
  const durationMs = finiteNonNegative(record.durationMs);
  if (durationMs === undefined) {
    return tokenUsage ? { durationMs: 0, usage: tokenUsage } : null;
  }

  const timeToFirstContentMs = finiteNonNegative(record.timeToFirstContentMs);
  const inputTokens = roundedNonNegative(record.inputTokens) ?? tokenUsage?.inputTokens;
  const outputTokens = roundedNonNegative(record.outputTokens) ?? tokenUsage?.outputTokens;
  const cacheReadTokens =
    roundedNonNegative(record.cacheReadTokens) ?? tokenUsage?.cacheReadTokens;
  const cacheWriteTokens =
    roundedNonNegative(record.cacheWriteTokens) ?? tokenUsage?.cacheWriteTokens;
  const reasoningTokens =
    roundedNonNegative(record.reasoningTokens) ?? tokenUsage?.reasoningTokens;
  const rawTotalTokens = roundedNonNegative(record.totalTokens) ?? tokenUsage?.totalTokens;
  const totalTokens =
    rawTotalTokens ??
    (inputTokens !== undefined || outputTokens !== undefined
      ? Math.max(
          0,
          Math.round(
            getModelUsageTotalTokens({
              inputTokens,
              outputTokens,
              cacheReadTokens,
              cacheWriteTokens,
              reasoningTokens,
            }),
          ),
        )
      : undefined);

  const mergedUsage: ModelUsage = {
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };

  return {
    durationMs,
    ...(timeToFirstContentMs !== undefined ? { timeToFirstContentMs } : {}),
    ...(hasPositiveModelUsage(mergedUsage) ? { usage: mergedUsage } : {}),
  };
}
