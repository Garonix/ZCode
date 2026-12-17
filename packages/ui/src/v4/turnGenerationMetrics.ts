import { calculateOutputTps } from "@zcode/shared";
import type { IntlInstance } from "@/i18n/IntlProvider.js";

export interface TurnGenerationMetricsInput {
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
 * 构建动作栏末尾只读生成指标（首字延迟 + 平均 token 速度）与 hover 明细；缺失维度静默隐藏。
 */
export function formatTurnGenerationMetricsDisplay(
  input: TurnGenerationMetricsInput,
  intl: IntlInstance,
): TurnGenerationMetricsDisplay | null {
  const latencyText = formatGenerationLatency(input.firstContentLatencyMs);
  const speedText = formatGenerationSpeed(input.generationOutputTokens, input.generationDurationMs);
  if (!latencyText && !speedText) return null;

  const inlineParts: string[] = [];
  const tooltipParts: string[] = [];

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
    const generationDurationText = formatGenerationLatency(input.generationDurationMs);
    const outputTokens = finiteNonNegative(input.generationOutputTokens);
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
