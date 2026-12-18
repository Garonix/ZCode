import { calculateOutputTps } from "@zcode/shared";
import type { TurnMetrics } from "@zcode/shared/zcode-protocol-v4";
import type { IntlInstance } from "@/i18n/IntlProvider.js";

export interface TurnGenerationMetricsInput {
  turnMetrics?: TurnMetrics;
  firstContentLatencyMs?: number;
  generationDurationMs?: number;
  generationOutputTokens?: number;
}

export interface TurnGenerationMetricsDisplay {
  inlineText: string;
  tooltip: string;
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * 格式化耗时（<1000ms 用 ms，1s~10s 保留 2 位小数，>=10s 保留 1 位小数）。
 */
export function formatGenerationLatency(ms: number | undefined): string | null {
  const validMs = finiteNonNegative(ms);
  if (validMs === undefined) return null;
  if (validMs < 1000) return `${Math.round(validMs)}ms`;
  const seconds = validMs / 1000;
  return `${seconds.toFixed(seconds >= 10 ? 1 : 2)}s`;
}

/**
 * 紧凑格式化 token 总量（<1000 原值，1k~100k 保留 1 位小数，>=100k 取整 k / 1 位 M）。
 */
export function formatCompactTokenCount(tokens: number | undefined): string | null {
  const validTokens = finiteNonNegative(tokens);
  if (validTokens === undefined || validTokens <= 0) return null;
  const rounded = Math.round(validTokens);
  if (rounded < 1_000) return String(rounded);
  if (rounded < 100_000) return `${(rounded / 1_000).toFixed(1).replace(/\.0$/u, "")}k`;
  if (rounded < 1_000_000) return `${Math.round(rounded / 1_000)}k`;
  return `${(rounded / 1_000_000).toFixed(1).replace(/\.0$/u, "")}M`;
}

/**
 * 复用全局同源 calculateOutputTps 格式化平均输出速率（>=100 取整，其余保留 1 位小数）。
 */
export function formatGenerationSpeed(
  outputTokens: number | undefined,
  generationDurationMs: number | undefined,
): string | null {
  const tps = calculateOutputTps(
    finiteNonNegative(outputTokens),
    finiteNonNegative(generationDurationMs) ?? null,
  );
  if (tps === null) return null;
  const formatted = tps >= 100 ? String(Math.round(tps)) : tps.toFixed(1);
  return `${formatted} tok/s`;
}

/**
 * 构建动作栏末尾只读生成指标（总 token 消耗 + 首字延迟 + 平均 token 速度）与 hover 明细；缺失维度静默隐藏。
 */
export function formatTurnGenerationMetricsDisplay(
  input: TurnGenerationMetricsInput,
  intl: IntlInstance,
): TurnGenerationMetricsDisplay | null {
  const structured = input.turnMetrics;
  const firstContentLatencyMs = structured?.firstContentLatencyMs ?? input.firstContentLatencyMs;
  const generationDurationMs = structured?.generationDurationMs ?? input.generationDurationMs;
  const timedOutputTokens = structured?.timedOutputTokens ?? input.generationOutputTokens;

  const compactTokens = formatCompactTokenCount(structured?.totalTokens);
  const latencyText = formatGenerationLatency(firstContentLatencyMs);
  const speedText = formatGenerationSpeed(timedOutputTokens, generationDurationMs);
  if (!compactTokens && !latencyText && !speedText) return null;

  const inlineParts: string[] = [];
  const tooltipParts: string[] = [];

  if (compactTokens && structured) {
    inlineParts.push(
      intl.formatMessage({ id: "chat.message.metrics.tokensShort" }, { tokens: compactTokens }),
    );
    tooltipParts.push(
      intl.formatMessage(
        { id: "chat.message.metrics.tokensTooltip" },
        {
          total: Math.round(structured.totalTokens).toLocaleString(),
          input: Math.round(structured.inputTokens).toLocaleString(),
          output: Math.round(structured.outputTokens).toLocaleString(),
        },
      ),
    );
    const cacheRead = finiteNonNegative(structured.cacheReadTokens);
    if (cacheRead !== undefined && cacheRead > 0) {
      tooltipParts.push(
        intl.formatMessage(
          { id: "chat.message.metrics.cacheReadTooltip" },
          { cacheRead: Math.round(cacheRead).toLocaleString() },
        ),
      );
    }
    const requestCount = finiteNonNegative(structured.modelRequestCount);
    if (requestCount !== undefined && requestCount > 0) {
      tooltipParts.push(
        intl.formatMessage(
          { id: "chat.message.metrics.requestsTooltip" },
          { count: Math.round(requestCount) },
        ),
      );
    }
  }

  if (latencyText) {
    inlineParts.push(
      intl.formatMessage({ id: "chat.message.metrics.ttftShort" }, { latency: latencyText }),
    );
    tooltipParts.push(
      intl.formatMessage({ id: "chat.message.metrics.ttftTooltip" }, { latency: latencyText }),
    );
  }

  if (speedText) {
    inlineParts.push(speedText);
    const generationDurationText = formatGenerationLatency(generationDurationMs);
    const outputTokens = finiteNonNegative(timedOutputTokens);
    if (generationDurationText && outputTokens !== undefined) {
      tooltipParts.push(
        intl.formatMessage(
          { id: "chat.message.metrics.speedTooltip" },
          {
            speed: speedText,
            tokens: Math.round(outputTokens).toLocaleString(),
            duration: generationDurationText,
          },
        ),
      );
    }
  }

  return {
    inlineText: inlineParts.join(" · "),
    tooltip: tooltipParts.join(" · "),
  };
}
