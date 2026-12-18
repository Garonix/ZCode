import { getModelUsageTotalTokens, SessionEventType } from "../deps.js";
import type { ModelNetworkStatusEvent, ModelUsage, SessionEvent } from "../deps.js";

export interface PersistedAssistantGenerationMetrics {
  durationMs: number;
  timeToFirstContentMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function pickRoundedToken(primary: unknown, fallback: unknown): number | undefined {
  const value = finiteNonNegative(primary) ?? finiteNonNegative(fallback);
  return value !== undefined ? Math.round(value) : undefined;
}

/**
 * 从当前 model step 的网络状态事件中提取最终完成请求的首字延迟、总耗时与完整 usage 拆分。
 */
export function extractStepGenerationMetrics(
  events: readonly SessionEvent[],
  networkEventStartIndex: number,
  fallbackUsage?: ModelUsage | number,
): PersistedAssistantGenerationMetrics | undefined {
  const fallback: ModelUsage | undefined =
    typeof fallbackUsage === "number" ? { outputTokens: fallbackUsage } : fallbackUsage;
  const stepEvents = events.slice(networkEventStartIndex);
  for (let index = stepEvents.length - 1; index >= 0; index -= 1) {
    const event = stepEvents[index];
    if (!event || event.type !== SessionEventType.ModelNetworkStatus) continue;
    const payload = event.payload as Partial<ModelNetworkStatusEvent> | undefined;
    if (!payload || payload.type !== "model_request_completed") continue;
    const durationMs = finiteNonNegative(payload.durationMs);
    if (durationMs === undefined) return undefined;
    const timeToFirstContentMs = finiteNonNegative(payload.timeToFirstContentMs);
    const inputTokens = pickRoundedToken(payload.usage?.inputTokens, fallback?.inputTokens);
    const outputTokens = pickRoundedToken(payload.usage?.outputTokens, fallback?.outputTokens);
    const cacheReadTokens = pickRoundedToken(
      payload.usage?.cacheReadTokens,
      fallback?.cacheReadTokens,
    );
    const cacheWriteTokens = pickRoundedToken(
      payload.usage?.cacheWriteTokens,
      fallback?.cacheWriteTokens,
    );
    const reasoningTokens = pickRoundedToken(
      payload.usage?.reasoningTokens,
      fallback?.reasoningTokens,
    );
    const rawTotalTokens = pickRoundedToken(payload.usage?.totalTokens, fallback?.totalTokens);
    const totalTokens =
      rawTotalTokens ??
      (inputTokens !== undefined || outputTokens !== undefined
        ? getModelUsageTotalTokens({
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            reasoningTokens,
          })
        : undefined);
    return {
      durationMs,
      ...(timeToFirstContentMs !== undefined ? { timeToFirstContentMs } : {}),
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      ...(totalTokens !== undefined ? { totalTokens } : {}),
      ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
      ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
      ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    };
  }
  return undefined;
}
