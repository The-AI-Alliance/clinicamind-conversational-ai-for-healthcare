/**
 * Test Langfuse integration via LiveKit's native OpenTelemetry
 * Usage: pnpm tsx scripts/test-langfuse.ts
 *
 * This tests that:
 * 1. Langfuse tracer provider initializes correctly
 * 2. Manual spans can be created for testing (though LiveKit creates them automatically)
 * 3. Traces are sent to Langfuse
 */

import { initLangfuse, flushLangfuse, isLangfuseReady } from "../src/observability/langfuse.js";
import { telemetry } from "@livekit/agents";

async function testNativeTracing() {
  console.log("Testing Langfuse native OpenTelemetry integration...\n");

  // Initialize Langfuse via LiveKit's telemetry
  const initialized = await initLangfuse();
  if (!initialized) {
    console.error("Failed to initialize Langfuse. Check environment variables:");
    console.error("  LANGFUSE_PUBLIC_KEY");
    console.error("  LANGFUSE_SECRET_KEY");
    console.error("  LANGFUSE_BASE_URL");
    process.exit(1);
  }

  console.log("Langfuse initialized:", isLangfuseReady());
  console.log(`Base URL: ${process.env.LANGFUSE_BASE_URL}\n`);

  // Create a test trace using LiveKit's tracer
  // In production, LiveKit creates these automatically for each agent session
  const { tracer } = telemetry;

  console.log("Creating test trace via LiveKit's tracer...\n");

  // Simulate a voice call session
  await tracer.startActiveSpan(
    async (sessionSpan) => {
      sessionSpan.setAttribute("lk.room_name", "test-room-123");
      sessionSpan.setAttribute("lk.agent_name", "Luna");
      sessionSpan.setAttribute("langfuse.session.id", "test-session-123");
      console.log("  - Session span started");

      // Simulate Turn 1: User speaks
      await tracer.startActiveSpan(
        async (turnSpan) => {
          turnSpan.setAttribute("lk.user_input", "Hi, I want to confirm my appointment");
          console.log("  - Turn 1 span (user input)");

          // Simulate user_turn span - lk.user_transcript → gen_ai.prompt
          await tracer.startActiveSpan(
            async (userTurnSpan) => {
              userTurnSpan.setAttribute("lk.user_transcript", "Hi, I want to confirm my appointment");
              await sleep(10);
              console.log("    - user_turn span (lk.user_transcript → gen_ai.prompt)");
            },
            { name: "user_turn" }
          );

          // Simulate STT
          await tracer.startActiveSpan(
            async (sttSpan) => {
              sttSpan.setAttribute("lk.transcription_delay", 85);
              await sleep(50);
              console.log("    - STT span");
            },
            { name: "stt" }
          );

          // Simulate LLM - using lk.* attributes that get transformed to gen_ai.*
          await tracer.startActiveSpan(
            async (llmSpan) => {
              // These lk.* attributes get transformed by LangfuseTransformingExporter:
              // lk.chat_ctx → gen_ai.prompt
              // lk.response.text → gen_ai.completion
              // (default model) → gen_ai.request.model
              llmSpan.setAttribute(
                "lk.chat_ctx",
                JSON.stringify([
                  { role: "system", content: "You are Luna, a friendly appointment assistant." },
                  { role: "user", content: "Hi, I want to confirm my appointment" },
                ])
              );
              llmSpan.setAttribute("lk.response.text", "Great! I can help you confirm your appointment...");
              llmSpan.setAttribute("gen_ai.usage.input_tokens", 150);
              llmSpan.setAttribute("gen_ai.usage.output_tokens", 45);
              await sleep(100);
              console.log("    - LLM generation span (lk.chat_ctx → gen_ai.prompt)");
            },
            { name: "llm_node" }
          );

          // Simulate TTS
          await tracer.startActiveSpan(
            async (ttsSpan) => {
              ttsSpan.setAttribute("lk.tts.label", "cartesia");
              ttsSpan.setAttribute("lk.input_text", "Great! I can help you...");
              await sleep(50);
              console.log("    - TTS span");
            },
            { name: "tts_node" }
          );
        },
        { name: "assistant_turn" }
      );

      // Simulate Turn 2: User confirms
      await tracer.startActiveSpan(
        async (turnSpan) => {
          turnSpan.setAttribute("lk.user_input", "Yes, please confirm it");
          console.log("  - Turn 2 span (confirmation)");

          // Test that model name defaults from transformer when not set
          await tracer.startActiveSpan(
            async (llmSpan) => {
              llmSpan.setAttribute(
                "lk.chat_ctx",
                JSON.stringify({
                  items: [
                    { role: "system", content: "You are Luna..." },
                    { role: "user", content: "Yes, please confirm it" },
                  ],
                })
              );
              llmSpan.setAttribute("lk.response.text", "Your appointment has been confirmed!");
              // Note: NOT setting gen_ai.request.model - transformer should add it
              llmSpan.setAttribute("gen_ai.usage.input_tokens", 180);
              llmSpan.setAttribute("gen_ai.usage.output_tokens", 35);
              await sleep(80);
              console.log("    - LLM span (model defaults from transformer)");
            },
            { name: "llm_node" }
          );

          await tracer.startActiveSpan(
            async (ttsSpan) => {
              ttsSpan.setAttribute("lk.tts.label", "cartesia");
              await sleep(40);
              console.log("    - TTS span");
            },
            { name: "tts_node" }
          );
        },
        { name: "assistant_turn" }
      );

      console.log("  - Session complete");
    },
    { name: "agent_session" }
  );

  console.log("\nFlushing traces to Langfuse...");
  await flushLangfuse();

  console.log("\n✓ Native OpenTelemetry trace sent successfully!");
  console.log(`\nView traces at: ${process.env.LANGFUSE_BASE_URL}`);

  console.log("\n=== How Native Tracing Works ===");
  console.log("In production, LiveKit automatically creates spans for:");
  console.log("  - agent_session (entire call)");
  console.log("  - assistant_turn (each conversation turn)");
  console.log("  - llm_node (LLM calls with token usage)");
  console.log("  - tts_node (TTS operations)");
  console.log("  - function_tool (tool calls)");
  console.log("  - end_of_turn_detection (EOU metrics)");
  console.log("\nNo manual tracing code needed - just call initLangfuse()!");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Run test
testNativeTracing()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Error:", err);
    process.exit(1);
  });
