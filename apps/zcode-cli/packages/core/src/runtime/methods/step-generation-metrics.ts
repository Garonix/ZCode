import { SessionEventType } from "../deps.js";
import type { ModelNetworkStatusEvent, SessionEvent } from "../deps.js";

export interface PersistedAssistantGenerationMetrics {
  durationMs: number;
  timeToFirstContentMs?: number;
  outputTokens?: number;
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * 从当前 model step 的网络状态事件中提取最终完成请求的首字延迟、总耗时与输出 token。
 */
export function extractStepGenerationMetrics(
  events: readonly SessionEvent[],
  networkEventStartIndex: number,
  fallbackOutputTokens?: number,
): PersistedAssistantGenerationMetrics | undefined {
  const stepEvents = events.slice(networkEventStartIndex);
  for (let index = stepEvents.length - 1; index >= 0; index -= 1) {
    const event = stepEvents[index];
    if (!event || event.type !== SessionEventType.ModelNetworkStatus) continue;
    const payload = event.payload as Partial<ModelNetworkStatusEvent> | undefined;
    if (!payload || payload.type !== "model_request_completed") continue;
    const durationMs = finiteNonNegative(payload.durationMs);
    if (durationMs === undefined) return undefined;
    const timeToFirstContentMs = finiteNonNegative(payload.timeToFirstContentMs);
    const outputTokens =
      finiteNonNegative(payload.usage?.outputTokens) ?? finiteNonNegative(fallbackOutputTokens);
    return {
      durationMs,
      ...(timeToFirstContentMs !== undefined ? { timeToFirstContentMs } : {}),
      ...(outputTokens !== undefined ? { outputTokens: Math.round(outputTokens) } : {}),
    };
  }
  return undefined;
}
