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
          usage: {
            inputTokens: 1_000,
            outputTokens: 100,
            cacheReadTokens: 400,
            cacheWriteTokens: 100,
          },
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
          usage: {
            inputTokens: 1_000,
            outputTokens: 100,
            cacheReadTokens: 400,
            cacheWriteTokens: 100,
          },
        },
        4,
      ),
      // 失败重试若有计费 usage，必须记入 totalTokens 与 modelRequestCount，但不得污染测速与 TTFT
      makeEvent(
        SessionEventType.ModelNetworkStatus,
        {
          ...modelCompletedPayload({
            requestId: "req-failed-retry",
            timeToFirstContentMs: 50,
            durationMs: 900,
            usage: { inputTokens: 800, outputTokens: 20, cacheReadTokens: 200 },
          }),
          type: "model_request_failed",
          retryable: true,
          message: "stream interrupted",
          reason: "network",
        },
        5,
      ),
      // 旁路标题生成不能污染主轮指标
      makeEvent(
        SessionEventType.ModelNetworkStatus,
        modelCompletedPayload({
          requestId: "req-title",
          querySource: "session_title",
          timeToFirstContentMs: 50,
          durationMs: 250,
          usage: { inputTokens: 5_000, outputTokens: 999 },
        }),
        6,
      ),
      // 缺少 TTFT 的步骤只累加 total token 账本，不能破坏 generationOutputTokens/generationDurationMs 同源比
      makeEvent(
        SessionEventType.ModelNetworkStatus,
        modelCompletedPayload({
          requestId: "req-missing-ttft",
          timeToFirstContentMs: undefined,
          durationMs: 1_000,
          usage: { inputTokens: 600, outputTokens: 50, cacheReadTokens: 100 },
        }),
        7,
      ),
      makeEvent(
        SessionEventType.ModelNetworkStatus,
        modelCompletedPayload({
          requestId: "req-2",
          timeToFirstContentMs: 300,
          durationMs: 2_300,
          usage: { inputTokens: 1_200, outputTokens: 200, cacheReadTokens: 500 },
        }),
        8,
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
        9,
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
        10,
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
      turnMetrics: {
        // 1000+100 + 800+20 + 600+50 + 1200+200 = 3970
        totalTokens: 3_970,
        inputTokens: 3_600,
        outputTokens: 370,
        cacheReadTokens: 1_200,
        cacheWriteTokens: 100,
        modelRequestCount: 4,
        firstContentLatencyMs: 500,
        generationDurationMs: 3_000,
        timedOutputTokens: 300,
      },
    });
    expect(
      calculateOutputTps(
        header!.turnMetrics?.timedOutputTokens,
        header!.turnMetrics?.generationDurationMs,
      ),
    ).toBe(100);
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
      turnMetrics: {
        totalTokens: 260,
        inputTokens: 100,
        outputTokens: 160,
        modelRequestCount: 1,
        firstContentLatencyMs: 400,
        generationDurationMs: 2_000,
        timedOutputTokens: 160,
      },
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

  it("缺少 generationMetrics 的历史多步会话冷恢复时仍能从 tokens 还原 totalTokens 且不伪造速度/延迟", () => {
    const legacyMessages: MessageWithParts[] = [
      {
        info: {
          id: "u-legacy" as never,
          sessionID: "session-1" as never,
          role: "user",
          time: { created: 1_700_000_000_000 },
          agent: "default",
          model: { providerID: "openai" as never, modelID: "gpt-5" as never },
          anchor: { turnId: "turn-legacy" as never, origin: "realUser" },
        },
        parts: [
          {
            id: "u-legacy-text" as never,
            sessionID: "session-1" as never,
            messageID: "u-legacy" as never,
            type: "text",
            text: "inspect codebase",
          },
        ],
      },
      {
        info: {
          id: "a-legacy-1" as never,
          sessionID: "session-1" as never,
          role: "assistant",
          time: { created: 1_700_000_000_200, completed: 1_700_000_002_000 },
          parentID: "u-legacy" as never,
          providerId: "openai" as never,
          modelId: "gpt-5" as never,
          mode: "build",
          agent: "zcode-agent",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { input: 2_000, output: 120, reasoning: 0, cache: { read: 500, write: 0 } },
          finish: "tool-calls",
        },
        parts: [
          {
            id: "a-legacy-tool" as never,
            sessionID: "session-1" as never,
            messageID: "a-legacy-1" as never,
            type: "tool",
            callID: "call-1",
            tool: "read",
            state: {
              status: "completed",
              input: { path: "README.md" },
              output: "ok",
              title: "read",
              metadata: {},
              time: { start: 1_700_000_002_100, end: 1_700_000_002_500 },
            },
          },
        ],
      },
      {
        info: {
          id: "a-legacy-2" as never,
          sessionID: "session-1" as never,
          role: "assistant",
          time: { created: 1_700_000_002_600, completed: 1_700_000_005_000 },
          parentID: "a-legacy-1" as never,
          providerId: "openai" as never,
          modelId: "gpt-5" as never,
          mode: "build",
          agent: "zcode-agent",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { input: 2_400, output: 280, reasoning: 0, cache: { read: 1_800, write: 0 } },
          finish: "stop",
        },
        parts: [
          {
            id: "a-legacy-2-text" as never,
            sessionID: "session-1" as never,
            messageID: "a-legacy-2" as never,
            type: "text",
            text: "summary done",
          },
        ],
      },
    ];

    const synthesized = synthesizeEventsFromMessages(legacyMessages, { sessionId: "session-1" });
    const projection = new ProductProjection("session-1", "cold");
    for (const ev of synthesized) {
      projection.applyEvent(ev);
    }

    const header = projection.getSnapshot().rows.window.find((row) => row.kind === "turnHeader");
    expect(header).toBeDefined();
    expect(turnHeaderRowSchema.parse(header)).toMatchObject({
      turnMetrics: {
        totalTokens: 4_800,
        inputTokens: 4_400,
        outputTokens: 400,
        cacheReadTokens: 2_300,
        modelRequestCount: 2,
      },
    });
    expect(header?.turnMetrics?.firstContentLatencyMs).toBeUndefined();
    expect(header?.turnMetrics?.generationDurationMs).toBeUndefined();
    expect(header?.turnMetrics?.timedOutputTokens).toBeUndefined();
  });
});
