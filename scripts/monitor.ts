#!/usr/bin/env tsx
/**
 * Real-time conversation monitor
 * Shows transcripts, responses, and latency metrics
 */

import 'dotenv/config';
import { createReadStream } from 'fs';
import { createInterface } from 'readline';
import { spawn } from 'child_process';

const COLORS = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  bgBlue: '\x1b[44m',
  bgGreen: '\x1b[42m',
};

interface CallMetrics {
  callSid: string;
  startTime: number;
  lastUserSpeech: number;
  lastTranscript: string;
  transcriptCount: number;
  responseCount: number;
  totalLlmLatency: number;
  totalTtsLatency: number;
}

const activeCalls = new Map<string, CallMetrics>();

function formatTime(date: Date): string {
  return date.toLocaleTimeString('en-US', { hour12: false });
}

function formatLatency(ms: number): string {
  if (ms < 500) return `${COLORS.green}${ms}ms${COLORS.reset}`;
  if (ms < 1000) return `${COLORS.yellow}${ms}ms${COLORS.reset}`;
  return `${COLORS.red}${ms}ms${COLORS.reset}`;
}

function printHeader() {
  console.clear();
  console.log(`${COLORS.bgBlue}${COLORS.white}${COLORS.bright} 🎙️  VOICE CONVERSATION MONITOR ${COLORS.reset}`);
  console.log(`${COLORS.dim}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${COLORS.reset}\n`);
}

function printMetrics() {
  if (activeCalls.size === 0) return;

  console.log(`\n${COLORS.dim}── Metrics ──${COLORS.reset}`);
  for (const [callSid, metrics] of activeCalls) {
    const avgLlm = metrics.responseCount > 0
      ? Math.round(metrics.totalLlmLatency / metrics.responseCount)
      : 0;
    const avgTts = metrics.responseCount > 0
      ? Math.round(metrics.totalTtsLatency / metrics.responseCount)
      : 0;

    console.log(`  Call: ${callSid.slice(-8)} | Turns: ${metrics.transcriptCount}/${metrics.responseCount} | Avg LLM: ${formatLatency(avgLlm)} | Avg TTS: ${formatLatency(avgTts)}`);
  }
  console.log('');
}

function parseLine(line: string) {
  // Extract timestamp
  const timestampMatch = line.match(/\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})/);
  const timestamp = timestampMatch ? new Date(timestampMatch[1].replace(' ', 'T')) : new Date();

  // Extract call SID
  const callSidMatch = line.match(/"callSid":\s*"([^"]+)"/);
  const callSid = callSidMatch ? callSidMatch[1] : null;

  // Detect event types
  if (line.includes('MediaStream connection established') && callSid) {
    activeCalls.set(callSid, {
      callSid,
      startTime: Date.now(),
      lastUserSpeech: Date.now(),
      lastTranscript: '',
      transcriptCount: 0,
      responseCount: 0,
      totalLlmLatency: 0,
      totalTtsLatency: 0,
    });
    console.log(`${COLORS.cyan}[${formatTime(timestamp)}]${COLORS.reset} ${COLORS.bgGreen}${COLORS.white} CALL STARTED ${COLORS.reset} ${callSid.slice(-12)}`);
  }

  if (line.includes('MediaStream connection closed') && callSid) {
    const metrics = activeCalls.get(callSid);
    if (metrics) {
      const duration = Math.round((Date.now() - metrics.startTime) / 1000);
      console.log(`${COLORS.cyan}[${formatTime(timestamp)}]${COLORS.reset} ${COLORS.red} CALL ENDED ${COLORS.reset} Duration: ${duration}s, Turns: ${metrics.transcriptCount}`);
      printMetrics();
      activeCalls.delete(callSid);
    }
  }

  // Transcript received
  const transcriptMatch = line.match(/"transcript":\s*"([^"]+)"/);
  if (line.includes('Processing transcript') && transcriptMatch && callSid) {
    const transcript = transcriptMatch[1];
    const metrics = activeCalls.get(callSid);
    if (metrics) {
      metrics.transcriptCount++;
      metrics.lastTranscript = transcript;
      metrics.lastUserSpeech = Date.now();
    }
    console.log(`${COLORS.cyan}[${formatTime(timestamp)}]${COLORS.reset} ${COLORS.blue}👤 USER:${COLORS.reset} "${transcript}"`);
  }

  // LLM routing
  if (line.includes('LLM routing decision')) {
    const llmMatch = line.match(/"llmChoice":\s*"([^"]+)"/);
    if (llmMatch) {
      const llm = llmMatch[1];
      console.log(`${COLORS.dim}            → Routing to: ${llm === 'qwen' ? COLORS.green : COLORS.magenta}${llm.toUpperCase()}${COLORS.reset}`);
    }
  }

  // Groq first token
  if (line.includes('Groq first token')) {
    const ttfbMatch = line.match(/"ttfb":\s*(\d+)/);
    if (ttfbMatch) {
      const ttfb = parseInt(ttfbMatch[1]);
      console.log(`${COLORS.dim}            → LLM TTFB: ${formatLatency(ttfb)}${COLORS.reset}`);
      if (callSid) {
        const metrics = activeCalls.get(callSid);
        if (metrics) metrics.totalLlmLatency += ttfb;
      }
    }
  }

  // Generated response
  const responseMatch = line.match(/"response":\s*"([^"]{1,100})/);
  if (line.includes('Generated response') && responseMatch && callSid) {
    const response = responseMatch[1];
    const metrics = activeCalls.get(callSid);
    if (metrics) {
      metrics.responseCount++;
      const e2eLatency = Date.now() - metrics.lastUserSpeech;
      console.log(`${COLORS.cyan}[${formatTime(timestamp)}]${COLORS.reset} ${COLORS.green}🤖 AGENT:${COLORS.reset} "${response}..."`);
      console.log(`${COLORS.dim}            → E2E latency: ${formatLatency(e2eLatency)}${COLORS.reset}`);
    }
  }

  // Audio sent
  if (line.includes('Audio sent to Twilio')) {
    const bytesMatch = line.match(/"audioBytes":\s*(\d+)/);
    const chunksMatch = line.match(/"chunks":\s*(\d+)/);
    if (bytesMatch && chunksMatch) {
      const bytes = parseInt(bytesMatch[1]);
      const durationMs = Math.round(bytes / 8); // 8000 samples/sec mulaw
      console.log(`${COLORS.dim}            → Audio: ${durationMs}ms (${chunksMatch[1]} chunks)${COLORS.reset}`);
    }
  }

  // Latency breakdown
  if (line.includes('LATENCY BREAKDOWN')) {
    const sttMatch = line.match(/"stt":\s*(\d+)/);
    const llmTTFBMatch = line.match(/"llmTTFB":\s*(\d+)/);
    const llmTotalMatch = line.match(/"llmTotal":\s*(\d+)/);
    const ttsMatch = line.match(/"tts":\s*(\d+)/);
    const e2eMatch = line.match(/"e2eTotal":\s*(\d+)/);
    const audioMsMatch = line.match(/"audioMs":\s*(\d+)/);

    console.log(`${COLORS.bright}${COLORS.cyan}   ┌─────────────────────────────────────┐${COLORS.reset}`);
    console.log(`${COLORS.bright}${COLORS.cyan}   │         LATENCY BREAKDOWN           │${COLORS.reset}`);
    console.log(`${COLORS.bright}${COLORS.cyan}   ├─────────────────────────────────────┤${COLORS.reset}`);

    if (sttMatch) {
      const stt = parseInt(sttMatch[1]);
      console.log(`${COLORS.cyan}   │${COLORS.reset} STT (Deepgram):    ${formatLatency(stt).padStart(18)}${COLORS.cyan} │${COLORS.reset}`);
    }
    if (llmTTFBMatch) {
      const llmTTFB = parseInt(llmTTFBMatch[1]);
      console.log(`${COLORS.cyan}   │${COLORS.reset} LLM TTFB (Groq):   ${formatLatency(llmTTFB).padStart(18)}${COLORS.cyan} │${COLORS.reset}`);
    }
    if (llmTotalMatch) {
      const llmTotal = parseInt(llmTotalMatch[1]);
      console.log(`${COLORS.cyan}   │${COLORS.reset} LLM Total:         ${formatLatency(llmTotal).padStart(18)}${COLORS.cyan} │${COLORS.reset}`);
    }
    if (ttsMatch) {
      const tts = parseInt(ttsMatch[1]);
      console.log(`${COLORS.cyan}   │${COLORS.reset} TTS (Cartesia):    ${formatLatency(tts).padStart(18)}${COLORS.cyan} │${COLORS.reset}`);
    }
    console.log(`${COLORS.bright}${COLORS.cyan}   ├─────────────────────────────────────┤${COLORS.reset}`);
    if (e2eMatch) {
      const e2e = parseInt(e2eMatch[1]);
      const status = e2e < 1500 ? COLORS.green + '✓' : e2e < 2500 ? COLORS.yellow + '~' : COLORS.red + '✗';
      console.log(`${COLORS.bright}${COLORS.cyan}   │${COLORS.reset} ${COLORS.bright}E2E TOTAL:         ${formatLatency(e2e).padStart(18)}${COLORS.cyan} │${COLORS.reset} ${status}${COLORS.reset}`);
    }
    if (audioMsMatch) {
      console.log(`${COLORS.cyan}   │${COLORS.reset} Audio duration:    ${audioMsMatch[1].padStart(14)}ms${COLORS.cyan} │${COLORS.reset}`);
    }
    console.log(`${COLORS.bright}${COLORS.cyan}   └─────────────────────────────────────┘${COLORS.reset}`);
    console.log('');
  }

  // Errors
  if (line.includes('ERROR') || line.includes('error')) {
    const errorMatch = line.match(/"message":\s*"([^"]+)"/);
    if (errorMatch) {
      console.log(`${COLORS.red}[${formatTime(timestamp)}] ❌ ERROR: ${errorMatch[1]}${COLORS.reset}`);
    }
  }
}

async function main() {
  printHeader();
  console.log(`${COLORS.yellow}Waiting for calls... (watching /tmp/voice-server.log)${COLORS.reset}\n`);
  console.log(`${COLORS.dim}Latency targets: LLM <300ms | TTS <200ms | E2E <1500ms${COLORS.reset}\n`);

  // Tail the log file
  const tail = spawn('tail', ['-f', '/tmp/voice-server.log']);

  const rl = createInterface({
    input: tail.stdout,
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    parseLine(line);
  }
}

main().catch(console.error);
