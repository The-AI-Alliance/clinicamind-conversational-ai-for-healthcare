/**
 * Langfuse Integration via LiveKit's Native OpenTelemetry
 *
 * Based on the official LiveKit + Langfuse integration pattern:
 * @see https://langfuse.com/integrations/frameworks/livekit
 *
 * Uses LiveKit's built-in telemetry which automatically traces:
 * - Session start/end
 * - Assistant turns (user input → LLM → TTS)
 * - LLM generations with token usage
 * - TTS operations
 * - Function tool calls
 * - End-of-turn detection
 */

import { telemetry } from "@livekit/agents";
const { setTracerProvider } = telemetry;
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { Resource } from "@opentelemetry/resources";
import {
  SimpleSpanProcessor,
  NodeTracerProvider,
  SpanExporter,
  ReadableSpan,
} from "@opentelemetry/sdk-trace-node";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { log } from "@livekit/agents";
import type { Attributes, AttributeValue } from "@opentelemetry/api";

// Lazy logger initialization
let _logger: ReturnType<typeof log> | null = null;
function getLogger() {
  if (!_logger) {
    try {
      _logger = log();
    } catch {
      return {
        info: console.log.bind(console),
        warn: console.warn.bind(console),
        error: console.error.bind(console),
        debug: console.log.bind(console),
      };
    }
  }
  return _logger;
}

let langfuseInitialized = false;
let tracerProvider: NodeTracerProvider | null = null;

export interface LangfuseConfig {
  publicKey?: string;
  secretKey?: string;
  baseUrl?: string;
  serviceName?: string;
  modelName?: string;
}

/**
 * Custom SpanExporter that transforms LiveKit's lk.* attributes to Langfuse-compatible gen_ai.* attributes.
 *
 * Langfuse expects specific attribute names for input/output mapping:
 * - Input: langfuse.observation.input > gen_ai.prompt > input.value
 * - Output: langfuse.observation.output > gen_ai.completion > output.value
 * - Model: langfuse.observation.model.name > gen_ai.request.model
 *
 * LiveKit uses lk.* attributes which need to be mapped:
 * - lk.chat_ctx → gen_ai.prompt
 * - lk.response.text → gen_ai.completion
 * - lk.user_transcript → gen_ai.prompt
 *
 * @see https://langfuse.com/integrations/native/opentelemetry
 */
class LangfuseTransformingExporter implements SpanExporter {
  constructor(
    private delegate: SpanExporter,
    private defaultModel: string = "qwen/qwen3-32b"
  ) {}

  export(
    spans: ReadableSpan[],
    resultCallback: (result: { code: number; error?: Error }) => void
  ): void {
    const transformed = spans.map((span) => this.transformSpan(span));
    this.delegate.export(transformed, (result) => {
      if (result.error) {
        console.error(`[Langfuse] Export failed:`, result.error);
      }
      resultCallback(result);
    });
  }

  private transformSpan(span: ReadableSpan): ReadableSpan {
    const attrs: Record<string, AttributeValue | undefined> = { ...span.attributes };

    // Apply transformations based on span name (case-insensitive, partial match)
    const spanNameLower = span.name.toLowerCase();
    if (spanNameLower.includes("llm") || spanNameLower === "llm_node") {
      this.transformLLMSpan(attrs);
    } else if (spanNameLower === "user_turn") {
      this.transformUserTurnSpan(attrs);
    } else if (spanNameLower.includes("tts")) {
      this.transformTTSSpan(attrs);
    } else if (spanNameLower === "agent_turn") {
      this.transformAgentTurnSpan(attrs);
    }

    // Create a plain object copy that implements ReadableSpan interface
    // This avoids issues with Object.create that caused Langfuse 500 errors
    const transformedSpan: ReadableSpan = {
      name: span.name,
      kind: span.kind,
      spanContext: () => span.spanContext(),
      parentSpanId: span.parentSpanId,
      startTime: span.startTime,
      endTime: span.endTime,
      status: span.status,
      attributes: attrs as Attributes,
      links: span.links,
      events: span.events,
      duration: span.duration,
      ended: span.ended,
      resource: span.resource,
      instrumentationLibrary: span.instrumentationLibrary,
      droppedAttributesCount: span.droppedAttributesCount,
      droppedEventsCount: span.droppedEventsCount,
      droppedLinksCount: span.droppedLinksCount,
    };

    return transformedSpan;
  }

  private transformLLMSpan(attrs: Record<string, AttributeValue | undefined>): void {
    // llm_node span has lk.chat_ctx (JSON) and lk.response.text

    // Extract just the last user message from chat context for input
    const chatCtx = attrs["lk.chat_ctx"];
    if (chatCtx && typeof chatCtx === "string") {
      try {
        const parsed = JSON.parse(chatCtx);
        const items = parsed.items || parsed;
        // Find the last user message
        const userMessages = items.filter((item: { role?: string }) => item.role === "user");
        const lastUserMsg = userMessages[userMessages.length - 1];
        if (lastUserMsg && lastUserMsg.content) {
          const userContent = Array.isArray(lastUserMsg.content)
            ? lastUserMsg.content.join(" ")
            : lastUserMsg.content;
          attrs["langfuse.observation.input"] = userContent;
          attrs["gen_ai.prompt"] = userContent;
          attrs["input.value"] = userContent;
        }
      } catch {
        // If parsing fails, use raw context
        attrs["langfuse.observation.input"] = chatCtx;
      }
    }

    // Map response text to output
    const response = attrs["lk.response.text"];
    if (response) {
      attrs["langfuse.observation.output"] = response;
      attrs["gen_ai.completion"] = response;
      attrs["output.value"] = response;
    }

    // Set model for cost calculation
    if (!attrs["gen_ai.request.model"]) {
      attrs["gen_ai.request.model"] = this.defaultModel;
    }

    // Mark as LLM generation type
    attrs["langfuse.observation.type"] = "generation";
  }

  private transformUserTurnSpan(attrs: Record<string, AttributeValue | undefined>): void {
    // user_turn span has lk.user_transcript with the user's speech
    const transcript = attrs["lk.user_transcript"];
    if (transcript) {
      // Set all input attribute variants for maximum compatibility with Langfuse
      attrs["langfuse.observation.input"] = transcript;
      attrs["gen_ai.prompt"] = transcript;
      attrs["input.value"] = transcript;
      // Also set as user message for clarity
      attrs["langfuse.span.name"] = `User: ${String(transcript).substring(0, 50)}`;
    }
  }

  private transformTTSSpan(attrs: Record<string, AttributeValue | undefined>): void {
    const inputText = attrs["lk.input_text"] || attrs["lk.text"] || attrs["lk.content"];
    if (inputText) {
      // TTS input is the text to be spoken
      attrs["langfuse.observation.input"] = inputText;
      attrs["input.value"] = inputText;
    }
  }

  private transformAgentTurnSpan(attrs: Record<string, AttributeValue | undefined>): void {
    // agent_turn span has lk.user_input with the user's message that triggered this turn
    const userInput = attrs["lk.user_input"];
    if (userInput) {
      attrs["langfuse.observation.input"] = userInput;
      attrs["input.value"] = userInput;
    }

    // The agent's response text (if available)
    const agentOutput = attrs["lk.response.text"];
    if (agentOutput) {
      attrs["langfuse.observation.output"] = agentOutput;
      attrs["output.value"] = agentOutput;
    }
  }

  async shutdown(): Promise<void> {
    return this.delegate.shutdown();
  }

  async forceFlush(): Promise<void> {
    return this.delegate.forceFlush?.() ?? Promise.resolve();
  }
}

/**
 * Initialize Langfuse tracing via LiveKit's native OpenTelemetry support.
 *
 * This follows the official LiveKit + Langfuse integration pattern:
 * 1. Create TracerProvider with OTLP exporter pointing to Langfuse
 * 2. Use set_tracer_provider() to hook into LiveKit's telemetry
 * 3. Pass metadata (like session.id) to group traces
 *
 * @param config - Optional configuration (defaults to env vars)
 * @returns true if initialized successfully
 */
export async function initLangfuse(config: LangfuseConfig = {}): Promise<boolean> {
  if (langfuseInitialized) {
    return true;
  }

  const publicKey = config.publicKey || process.env.LANGFUSE_PUBLIC_KEY;
  const secretKey = config.secretKey || process.env.LANGFUSE_SECRET_KEY;
  const baseUrl = config.baseUrl || process.env.LANGFUSE_BASE_URL;
  const serviceName = config.serviceName || "voice-agent";
  const modelName = config.modelName || process.env.LANGFUSE_DEFAULT_MODEL || "qwen/qwen3-32b";

  if (!publicKey || !secretKey) {
    getLogger().warn("LANGFUSE_PUBLIC_KEY or LANGFUSE_SECRET_KEY not set - Langfuse tracing disabled");
    return false;
  }

  if (!baseUrl) {
    getLogger().warn("LANGFUSE_BASE_URL not set - Langfuse tracing disabled");
    return false;
  }

  try {
    // Create Basic auth header for Langfuse OTLP endpoint
    const authHeader = Buffer.from(`${publicKey}:${secretKey}`).toString("base64");

    // Set OTEL environment variables (matching Python pattern)
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `${baseUrl.replace(/\/$/, "")}/api/public/otel`;
    process.env.OTEL_EXPORTER_OTLP_HEADERS = `Authorization=Basic ${authHeader}`;

    // Configure OTLP exporter pointing to Langfuse
    // Note: Langfuse only supports HTTP/protobuf, not gRPC
    const exporter = new OTLPTraceExporter({
      url: `${baseUrl.replace(/\/$/, "")}/api/public/otel/v1/traces`,
      headers: {
        Authorization: `Basic ${authHeader}`,
      },
    });

    // Create resource with service name
    const resource = new Resource({
      [ATTR_SERVICE_NAME]: serviceName,
    });

    // Create tracer provider (simple, matching Python pattern)
    tracerProvider = new NodeTracerProvider({
      resource,
    });

    // Wrap exporter to log all results for debugging
    const loggingExporter: SpanExporter = {
      export(spans, resultCallback) {
        console.log(`[Langfuse] Exporting ${spans.length} spans`);
        exporter.export(spans, (result) => {
          if (result.code !== 0 || result.error) {
            console.error(`[Langfuse] Export FAILED:`, result.error?.message || result.code);
          } else {
            console.log(`[Langfuse] Export SUCCESS: ${spans.length} spans`);
          }
          resultCallback(result);
        });
      },
      shutdown: () => exporter.shutdown(),
      forceFlush: () => exporter.forceFlush?.() ?? Promise.resolve(),
    };

    // Use SimpleSpanProcessor - BatchSpanProcessor causes issues
    tracerProvider.addSpanProcessor(new SimpleSpanProcessor(loggingExporter));

    // Register globally
    tracerProvider.register();

    // Set as LiveKit's tracer provider
    setTracerProvider(tracerProvider);

    langfuseInitialized = true;
    getLogger().info({ baseUrl, serviceName, modelName }, "Langfuse tracing enabled via LiveKit OpenTelemetry");
    return true;
  } catch (error) {
    getLogger().error({ error }, "Failed to initialize Langfuse");
    return false;
  }
}

/**
 * Update tracer metadata for a specific call/session.
 * Call this when a new call starts to set the session ID.
 *
 * This is the key to grouping traces by call in Langfuse.
 *
 * @param sessionId - The session/room name to use for grouping
 * @param additionalMetadata - Optional additional metadata
 *
 * @example
 * ```typescript
 * // When a call starts (in agent entry)
 * setLangfuseSession(ctx.room.name, {
 *   'user.phone': callerPhone,
 * });
 * ```
 */
export function setLangfuseSession(
  sessionId: string,
  additionalMetadata?: Record<string, string | number | boolean>
): void {
  if (!tracerProvider) {
    getLogger().warn("Cannot set Langfuse session - not initialized");
    return;
  }

  const metadata: Attributes = {
    "langfuse.session.id": sessionId,
    ...additionalMetadata,
  };

  // Update LiveKit's tracer with new metadata
  setTracerProvider(tracerProvider, { metadata });
  getLogger().debug({ sessionId }, "Langfuse session metadata updated");
}

/**
 * Check if Langfuse is initialized
 */
export function isLangfuseReady(): boolean {
  return langfuseInitialized;
}

/**
 * Flush pending traces to Langfuse.
 * Call this before shutdown to ensure all traces are sent.
 */
export async function flushLangfuse(): Promise<void> {
  if (tracerProvider) {
    await tracerProvider.forceFlush();
  }
}

/**
 * Shutdown Langfuse tracer provider.
 * Call this on application shutdown.
 */
export async function shutdownLangfuse(): Promise<void> {
  if (tracerProvider) {
    await tracerProvider.shutdown();
    tracerProvider = null;
    langfuseInitialized = false;
  }
}

/**
 * Get the tracer provider for manual flush operations.
 * Useful for registering shutdown callbacks.
 */
export function getLangfuseTracerProvider(): NodeTracerProvider | null {
  return tracerProvider;
}
