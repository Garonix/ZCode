import type { ModelNetworkStatusPayload } from "@zcode/contracts";
import type { TurnHeaderRow } from "@zcode/shared/zcode-protocol-v4";

export interface PersistedStepGenerationMetrics {
  durationMs: number;
  timeToFirstContentMs?: number;
  outputTokens?: number;
}

export interface TurnGenerationMetricsPatch {
  firstContentLatencyMs?: number;
  generationDurationMs?: number;
  generationOutputTokens?: number;
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * 从主轮模型完成事件提取同源的首字延迟与纯生成指标增量，供 live 投影与冷恢复共用。
 */
export function applyTurnGenerationMetricsToHeader(
  headerRow: TurnHeaderRow,
  payload: ModelNetworkStatusPayload,
): TurnGenerationMetricsPatch | null {
  if (
    (payload.querySource !== undefined && payload.querySource !== "main_turn") ||
    payload.type !== "model_request_completed"
  ) {
    return null;
  }

  const timeToFirstContentMs = finiteNonNegative(payload.timeToFirstContentMs);
  if (timeToFirstContentMs === undefined) return null;

  const patch: TurnGenerationMetricsPatch = {};
  if (headerRow.firstContentLatencyMs === undefined) {
    patch.firstContentLatencyMs = timeToFirstContentMs;
  }

  const durationMs = finiteNonNegative(payload.durationMs);
  const rawOutputTokens = finiteNonNegative(payload.usage?.outputTokens);
  if (
    durationMs !== undefined &&
    durationMs > timeToFirstContentMs &&
    rawOutputTokens !== undefined
  ) {
    patch.generationDurationMs =
      (headerRow.generationDurationMs ?? 0) + (durationMs - timeToFirstContentMs);
    patch.generationOutputTokens =
      (headerRow.generationOutputTokens ?? 0) + Math.round(rawOutputTokens);
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * 从 transcript assistant.info.metadata 读取持久化的 step 生成指标；畸形字段返回 null。
 */
export function parsePersistedStepGenerationMetrics(
  metadata: unknown,
): PersistedStepGenerationMetrics | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const raw = (metadata as Record<string, unknown>).generationMetrics;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const durationMs = finiteNonNegative(record.durationMs);
  if (durationMs === undefined) return null;
  const timeToFirstContentMs = finiteNonNegative(record.timeToFirstContentMs);
  const outputTokens = finiteNonNegative(record.outputTokens);
  return {
    durationMs,
    ...(timeToFirstContentMs !== undefined ? { timeToFirstContentMs } : {}),
    ...(outputTokens !== undefined ? { outputTokens: Math.round(outputTokens) } : {}),
  };
}
