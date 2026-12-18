import { describe, expect, it } from "vitest";
import { SessionEventType, type SessionEvent } from "@zcode/contracts";
import { extractStepGenerationMetrics } from "../src/runtime/methods/step-generation-metrics.js";

function networkEvent(payload: unknown): SessionEvent {
  return {
    id: "ev-1",
    sessionId: "s1",
    turnId: "t1",
    traceId: "tr-1",
    sequenceNumber: 1,
    timestamp: new Date(),
    type: SessionEventType.ModelNetworkStatus,
    payload,
  } as SessionEvent;
}

describe("extractStepGenerationMetrics", () => {
  it("从当前 step 的 model_request_completed 提取耗时、TTFT 与 outputTokens", () => {
    const events: SessionEvent[] = [
      networkEvent({
        type: "model_request_completed",
        durationMs: 900,
        timeToFirstContentMs: 200,
        usage: { outputTokens: 50 },
      }),
      networkEvent({
        type: "model_request_started",
      }),
      networkEvent({
        type: "model_request_completed",
        durationMs: 2_200,
        timeToFirstContentMs: 350,
        usage: { outputTokens: 180 },
      }),
    ];

    expect(extractStepGenerationMetrics(events, 1, 999)).toEqual({
      durationMs: 2_200,
      timeToFirstContentMs: 350,
      outputTokens: 180,
      totalTokens: 180,
    });
  });

  it("网络事件缺失 usage 时回退到传入的 fallback usage", () => {
    const events: SessionEvent[] = [
      networkEvent({
        type: "model_request_completed",
        durationMs: 1_500,
        timeToFirstContentMs: 300,
      }),
    ];

    expect(
      extractStepGenerationMetrics(events, 0, {
        inputTokens: 800,
        outputTokens: 120,
        cacheReadTokens: 300,
        cacheWriteTokens: 100,
      }),
    ).toEqual({
      durationMs: 1_500,
      timeToFirstContentMs: 300,
      inputTokens: 800,
      outputTokens: 120,
      totalTokens: 920,
      cacheReadTokens: 300,
      cacheWriteTokens: 100,
    });
  });

  it("仍兼容数字形式的 fallbackOutputTokens", () => {
    const events: SessionEvent[] = [
      networkEvent({
        type: "model_request_completed",
        durationMs: 1_500,
        timeToFirstContentMs: 300,
      }),
    ];

    expect(extractStepGenerationMetrics(events, 0, 120)).toEqual({
      durationMs: 1_500,
      timeToFirstContentMs: 300,
      outputTokens: 120,
      totalTokens: 120,
    });
  });
});
