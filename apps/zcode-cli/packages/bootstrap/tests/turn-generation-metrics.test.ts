import { describe, expect, it } from "vitest";
import { SessionEventType, type MessageWithParts, type SessionEvent } from "@zcode/contracts";
import { calculateOutputTps } from "@zcode/shared";
import { turnHeaderRowSchema } from "@zcode/shared/zcode-protocol-v4";
import { mergeColdConversationEvents } from "../src/zcode-protocol-v4/cold-event-merge.js";
import { ProductProjection } from "../src/zcode-protocol-v4/product-projection.js";
import { synthesizeEventsFromMessages } from "../src/zcode-protocol-v4/transcript-hydration.js";

function makeEvent(
  type: SessionEvent["type"],
  payload: unknown,
  seq: number,
  turnId = "turn-1",
): SessionEvent {
  return {
    id: `event-${seq}`,
    sessionId: "session-1",
    turnId,
    traceId: "trace-1",
    sequenceNumber: seq,
    timestamp: new Date(1_700_000_000_000 + seq * 100),
    type,
    payload,
  } as SessionEvent;
}

function modelCompletedPayload(overrides: Record<string, unknown> = {}) {
  return {
    type: "model_request_completed",
    timestamp: new Date(1_700_000_001_000).toISOString(),
    traceId: "trace-1",
    requestId: "req-1",
    providerId: "openai",
    modelId: "gpt-5",
    baseURL: "https://api.example.com/v1",
    transport: "http",
    attempt: 1,
    maxAttempts: 3,
    querySource: "main_turn",
    durationMs: 2_400,
    finishReason: "stop",
    timeToFirstContentMs: 400,
    usage: {
      inputTokens: 500,
      outputTokens: 160,
    },
    ...overrides,
  };
}

describe("TurnHeaderRow 生成指标投影（首字延迟与平均 token 速度）", () => {
  it("多步 main_turn 模型调用同源累加 generationDurationMs 与 generationOutputTokens，首字延迟取首次请求", () => {
    const projection = new ProductProjection("session-1", "test");
    const events: SessionEvent[] = [
      makeEvent(SessionEventType.SessionCreated, { mode: "default" }, 1, undefined as never),
      makeEvent(
        SessionEventType.TurnStarted,
        { input: "hi", sourceCommandId: "cmd-1", inputOrigin: "desktop" },
        2,
      ),
      makeEvent(
        SessionEventType.ModelNetworkStatus,
        modelCompletedPayload({
          requestId: "req-1",
          timeToFirstContentMs: 500,
          durationMs: 1_500,
          usage: { outputTokens: 100 },
        }),
        3,
      ),
      makeEvent(
        SessionEventType.ModelComplete,
        {
          content: "",
          stopReason: "tool_use",
          querySource: "main_turn",
          toolCallCount: 1,
          usage: { outputTokens: 100 },
        },
        4,
      ),
      // 旁路标题生成不能污染主轮指标
      makeEvent(
        SessionEventType.ModelNetworkStatus,
        modelCompletedPayload({
          requestId: "req-title",
          querySource: "session_title",
          timeToFirstContentMs: 50,
          durationMs: 250,
          usage: { outputTokens: 999 },
        }),
        5,
      ),
      // 缺少 TTFT 的步骤只累加 total outputTokens，不能破坏 generationOutputTokens/generationDurationMs 同源比
      makeEvent(
        SessionEventType.ModelNetworkStatus,
        modelCompletedPayload({
          requestId: "req-missing-ttft",
          timeToFirstContentMs: undefined,
          durationMs: 1_000,
          usage: { outputTokens: 50 },
        }),
        6,
      ),
      makeEvent(
        SessionEventType.ModelNetworkStatus,
        modelCompletedPayload({
          requestId: "req-2",
          timeToFirstContentMs: 300,
          durationMs: 2_300,
          usage: { outputTokens: 200 },
        }),
        7,
      ),
      makeEvent(
        SessionEventType.ModelComplete,
        {
          content: "done",
          stopReason: "end_turn",
          querySource: "main_turn",
          toolCallCount: 0,
          usage: { outputTokens: 250 },
        },
        8,
      ),
      makeEvent(
        SessionEventType.TurnComplete,
        {
          response: "done",
          tokenCount: 350,
          toolCallCount: 1,
          duration: 5_000,
          resultType: "success",
        },
        9,
      ),
    ];

    for (const ev of events) {
      projection.applyEvent(ev);
    }

    const header = projection.getSnapshot().rows.window.find((row) => row.kind === "turnHeader");
    expect(header).toBeDefined();
    expect(turnHeaderRowSchema.parse(header)).toMatchObject({
      firstContentLatencyMs: 500,
      generationDurationMs: 3_000,
      generationOutputTokens: 300,
      outputTokens: 350,
    });
    expect(calculateOutputTps(header!.generationOutputTokens, header!.generationDurationMs)).toBe(
      100,
    );
  });

  it("冷恢复重放持久化 generationMetrics 与 live 投影等价，且 cold-event-merge 无未分类诊断", () => {
    const messages: MessageWithParts[] = [
      {
        info: {
          id: "u1" as never,
          sessionID: "session-1" as never,
          role: "user",
          time: { created: 1_700_000_000_000 },
          agent: "default",
          model: { providerID: "openai" as never, modelID: "gpt-5" as never },
          anchor: { turnId: "turn-1" as never, origin: "realUser" },
        },
        parts: [
          {
            id: "u1-text" as never,
            sessionID: "session-1" as never,
            messageID: "u1" as never,
            type: "text",
            text: "hello",
          },
        ],
      },
      {
        info: {
          id: "a1" as never,
          sessionID: "session-1" as never,
          role: "assistant",
          time: { created: 1_700_000_000_100, completed: 1_700_000_002_500 },
          parentID: "u1" as never,
          providerId: "openai" as never,
          modelId: "gpt-5" as never,
          mode: "build",
          agent: "zcode-agent",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { input: 100, output: 160, reasoning: 0, cache: { read: 0, write: 0 } },
          finish: "stop",
          metadata: {
            generationMetrics: {
              durationMs: 2_400,
              timeToFirstContentMs: 400,
              outputTokens: 160,
            },
          },
        },
        parts: [
          {
            id: "a1-text" as never,
            sessionID: "session-1" as never,
            messageID: "a1" as never,
            type: "text",
            text: "world",
          },
        ],
      },
    ];

    const synthesized = synthesizeEventsFromMessages(messages, { sessionId: "session-1" });
    const projection = new ProductProjection("session-1", "cold");
    for (const ev of synthesized) {
      projection.applyEvent(ev);
    }

    const header = projection.getSnapshot().rows.window.find((row) => row.kind === "turnHeader");
    expect(header).toBeDefined();
    expect(header).toMatchObject({
      firstContentLatencyMs: 400,
      generationDurationMs: 2_000,
      generationOutputTokens: 160,
    });
    expect(calculateOutputTps(header!.generationOutputTokens, header!.generationDurationMs)).toBe(
      80,
    );

    // 验证 sealed turn 的内存 ModelNetworkStatus 在 cold-event-merge 中被正确收口抑制
    const memoryEvents: SessionEvent[] = [
      makeEvent(
        SessionEventType.TurnStarted,
        { input: "hello", sourceCommandId: "cmd-1", inputOrigin: "desktop" },
        1,
      ),
      makeEvent(SessionEventType.ModelNetworkStatus, modelCompletedPayload(), 2),
      makeEvent(
        SessionEventType.TurnComplete,
        {
          response: "world",
          tokenCount: 160,
          toolCallCount: 0,
          duration: 2_400,
          resultType: "success",
        },
        3,
      ),
    ];
    const merged = mergeColdConversationEvents({
      memoryEvents,
      messages,
      sessionId: "session-1",
    });
    expect(
      merged.diagnostics.some(
        (diagnostic) => diagnostic.code === "cold_merge.unclassified_event_preserved",
      ),
    ).toBe(false);
  });
});
