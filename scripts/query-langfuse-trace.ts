#!/usr/bin/env tsx
/**
 * Langfuse Trace Query Tool
 *
 * Query and analyze Langfuse traces for debugging OTEL attribute mapping.
 *
 * Usage:
 *   pnpm tsx scripts/query-langfuse-trace.ts [room-name]
 *
 * Examples:
 *   pnpm tsx scripts/query-langfuse-trace.ts "room-_+12129698870_SesprPigxtXD"
 *   pnpm tsx scripts/query-langfuse-trace.ts  # uses default test room
 *
 * @see docs/langfuse-otel-guide.md for attribute mapping reference
 */

import Langfuse from "langfuse";
import "dotenv/config";

const langfuse = new Langfuse({
  publicKey: process.env.LANGFUSE_PUBLIC_KEY!,
  secretKey: process.env.LANGFUSE_SECRET_KEY!,
  baseUrl: process.env.LANGFUSE_BASE_URL!,
});

const roomName = process.argv[2] || "room-_+12129698870_SesprPigxtXD";

interface SpanAnalysis {
  count: number;
  hasLkChatCtx: number;
  hasLkResponseText: number;
  hasGenAiPrompt: number;
  hasGenAiCompletion: number;
  hasLangfuseInput: number;
  hasLangfuseOutput: number;
  hasInput: number;
  hasOutput: number;
  langfuseType: string;
}

async function main() {
  console.log(`
╔════════════════════════════════════════════════════════════════════╗
║            Langfuse Trace Analysis Tool                            ║
╚════════════════════════════════════════════════════════════════════╝
`);
  console.log(`Room: ${roomName}`);
  console.log(`Langfuse: ${process.env.LANGFUSE_BASE_URL}\n`);

  // Fetch traces for session
  const traces = await langfuse.fetchTraces({
    sessionId: roomName,
    limit: 10,
  });

  if (traces.data.length === 0) {
    console.log("❌ No traces found for this session ID.\n");
    console.log("Try searching recent traces instead...\n");
    await langfuse.shutdownAsync();
    return;
  }

  console.log(`Found ${traces.data.length} traces:\n`);
  for (const trace of traces.data) {
    console.log(`  • ${trace.name} (${trace.id})`);
    console.log(`    Timestamp: ${trace.timestamp}`);
  }

  // Find the main agent_session trace
  const agentSessionTrace = traces.data.find((t) => t.name === "agent_session");
  if (!agentSessionTrace) {
    console.log("\n❌ No agent_session trace found.");
    await langfuse.shutdownAsync();
    return;
  }

  console.log(`\n${"─".repeat(70)}`);
  console.log(`Analyzing agent_session trace: ${agentSessionTrace.id}`);
  console.log(`${"─".repeat(70)}\n`);

  // Fetch all observations
  const observations = await langfuse.fetchObservations({
    traceId: agentSessionTrace.id,
    limit: 100,
  });

  console.log(`Total observations: ${observations.data.length}\n`);

  // Analyze spans
  const analysis: Record<string, SpanAnalysis> = {};

  for (const obs of observations.data) {
    const name = obs.name || "(unnamed)";
    if (!analysis[name]) {
      analysis[name] = {
        count: 0,
        hasLkChatCtx: 0,
        hasLkResponseText: 0,
        hasGenAiPrompt: 0,
        hasGenAiCompletion: 0,
        hasLangfuseInput: 0,
        hasLangfuseOutput: 0,
        hasInput: 0,
        hasOutput: 0,
        langfuseType: obs.type || "SPAN",
      };
    }

    const a = analysis[name];
    a.count++;

    const meta = obs.metadata as Record<string, unknown> | null;
    const attrs = (meta?.attributes || {}) as Record<string, unknown>;

    if (attrs["lk.chat_ctx"]) a.hasLkChatCtx++;
    if (attrs["lk.response.text"]) a.hasLkResponseText++;
    if (attrs["gen_ai.prompt"]) a.hasGenAiPrompt++;
    if (attrs["gen_ai.completion"]) a.hasGenAiCompletion++;
    if (attrs["langfuse.observation.input"]) a.hasLangfuseInput++;
    if (attrs["langfuse.observation.output"]) a.hasLangfuseOutput++;
    if (obs.input) a.hasInput++;
    if (obs.output) a.hasOutput++;
  }

  // Print analysis table
  console.log("Attribute Analysis by Span Type:\n");
  console.log(
    "┌──────────────────┬───────┬──────┬─────────────┬─────────────┬───────────────┬────────────────┬───────┬────────┐"
  );
  console.log(
    "│ Span Type        │ Count │ Type │ lk.chat_ctx │ gen_ai.prmt │ langfuse.inp  │ langfuse.out   │ INPUT │ OUTPUT │"
  );
  console.log(
    "├──────────────────┼───────┼──────┼─────────────┼─────────────┼───────────────┼────────────────┼───────┼────────┤"
  );

  const sorted = Object.entries(analysis).sort((a, b) => b[1].count - a[1].count);
  for (const [name, a] of sorted) {
    const typeShort = a.langfuseType === "GENERATION" ? "GEN" : "SPAN";
    const row = [
      name.padEnd(16).slice(0, 16),
      String(a.count).padStart(5),
      typeShort.padStart(4),
      `${a.hasLkChatCtx}/${a.count}`.padStart(11),
      `${a.hasGenAiPrompt}/${a.count}`.padStart(11),
      `${a.hasLangfuseInput}/${a.count}`.padStart(13),
      `${a.hasLangfuseOutput}/${a.count}`.padStart(14),
      `${a.hasInput}/${a.count}`.padStart(5),
      `${a.hasOutput}/${a.count}`.padStart(6),
    ];
    console.log(`│ ${row.join(" │ ")} │`);
  }
  console.log(
    "└──────────────────┴───────┴──────┴─────────────┴─────────────┴───────────────┴────────────────┴───────┴────────┘"
  );

  // Show sample LLM data
  console.log(`\n${"─".repeat(70)}`);
  console.log("Sample LLM Observations:");
  console.log(`${"─".repeat(70)}\n`);

  const llmNodes = observations.data.filter((o) => o.name === "llm_node").slice(0, 2);
  const llmRequests = observations.data.filter((o) => o.name === "llm_request").slice(0, 2);

  for (const obs of [...llmNodes, ...llmRequests]) {
    console.log(`\n◆ ${obs.name} (${obs.type})`);
    console.log(`  ID: ${obs.id}`);
    console.log(`  Model: ${obs.model || "(not set)"}`);
    console.log(`  INPUT: ${obs.input ? "✅ Present" : "❌ NULL"}`);
    console.log(`  OUTPUT: ${obs.output ? "✅ Present" : "❌ NULL"}`);

    if (obs.output) {
      const outputStr = JSON.stringify(obs.output);
      console.log(`  OUTPUT value: "${outputStr.slice(0, 80)}${outputStr.length > 80 ? "..." : ""}"`);
    }

    const meta = obs.metadata as Record<string, unknown> | null;
    const attrs = (meta?.attributes || {}) as Record<string, unknown>;

    const relevantAttrs = Object.entries(attrs).filter(
      ([k]) => k.startsWith("lk.chat") || k.startsWith("gen_ai.") || k.startsWith("langfuse.")
    );

    if (relevantAttrs.length > 0) {
      console.log("  Key attributes:");
      for (const [key, value] of relevantAttrs.slice(0, 5)) {
        const valueStr = typeof value === "string" ? value : JSON.stringify(value);
        console.log(`    • ${key}: ${valueStr.slice(0, 60)}${valueStr.length > 60 ? "..." : ""}`);
      }
    }

    if (obs.usage) {
      console.log(`  Usage: ${JSON.stringify(obs.usage)}`);
    }
  }

  // Summary
  console.log(`\n${"═".repeat(70)}`);
  console.log("Summary:");
  console.log(`${"═".repeat(70)}\n`);

  const llmNodeAnalysis = analysis["llm_node"];
  const llmRequestAnalysis = analysis["llm_request"];

  if (llmNodeAnalysis) {
    const inputOk = llmNodeAnalysis.hasInput > 0 || llmNodeAnalysis.hasLangfuseInput > 0;
    const outputOk = llmNodeAnalysis.hasOutput > 0;
    console.log(`llm_node (${llmNodeAnalysis.count} spans):`);
    console.log(`  • lk.chat_ctx present: ${llmNodeAnalysis.hasLkChatCtx > 0 ? "✅" : "❌"}`);
    console.log(`  • INPUT working: ${inputOk ? "✅" : "❌"}`);
    console.log(`  • OUTPUT working: ${outputOk ? "✅" : "❌"}`);
  }

  if (llmRequestAnalysis) {
    const inputOk = llmRequestAnalysis.hasInput > 0 || llmRequestAnalysis.hasLangfuseInput > 0;
    const outputOk = llmRequestAnalysis.hasOutput > 0;
    console.log(`\nllm_request (GENERATION, ${llmRequestAnalysis.count} spans):`);
    console.log(`  • gen_ai.request.model: Check manually in Langfuse UI`);
    console.log(`  • INPUT working: ${inputOk ? "✅" : "❌"}`);
    console.log(`  • OUTPUT working: ${outputOk ? "✅" : "❌"}`);
  }

  const sessionIdPresent = observations.data.some((o) => {
    const meta = o.metadata as Record<string, unknown> | null;
    const attrs = (meta?.attributes || {}) as Record<string, unknown>;
    return !!attrs["langfuse.session.id"];
  });

  console.log(`\nSession grouping: ${sessionIdPresent ? "✅ Working" : "❌ Not working"}`);
  console.log(`\nView in Langfuse: ${process.env.LANGFUSE_BASE_URL}/sessions/${encodeURIComponent(roomName)}`);

  await langfuse.shutdownAsync();
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
