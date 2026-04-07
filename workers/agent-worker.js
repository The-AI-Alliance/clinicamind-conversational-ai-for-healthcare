import { loadConfig } from '../src/config/config.js';
import { logger } from '../src/observability/logger.js';
import { createWorker } from '../src/agent/worker.js';
import { getRedisClient, closeRedisClient } from '../src/state/redis.client.js';
const activeWorkers = new Map();
async function main() {
    logger.info('Starting Voice Agent Worker');
    try {
        loadConfig();
        logger.info('Configuration loaded');
        // Test Redis connection
        const redis = getRedisClient();
        await redis.ping();
        logger.info('Redis connection established');
        // Set up graceful shutdown
        process.on('SIGINT', () => shutdown('SIGINT'));
        process.on('SIGTERM', () => shutdown('SIGTERM'));
        // In a real implementation, this would listen for incoming calls
        // via LiveKit webhooks or Twilio webhooks
        logger.info('Worker ready and waiting for calls');
        // Keep the process running
        await new Promise(() => { });
    }
    catch (error) {
        logger.error({ error }, 'Failed to start worker');
        process.exit(1);
    }
}
export async function handleIncomingCall(roomName) {
    logger.info({ roomName }, 'Handling incoming call');
    const worker = createWorker({
        onCallStarted: (callId, room) => {
            logger.info({ callId, room }, 'Call started');
            activeWorkers.set(callId, worker);
        },
        onCallEnded: (callId, room) => {
            logger.info({ callId, room }, 'Call ended');
            activeWorkers.delete(callId);
        },
        onTranscript: (callId, role, text) => {
            logger.info({ callId, role, text }, 'Transcript');
        },
    });
    await worker.joinRoom(roomName, 'inbound');
    return worker.getCallId();
}
export async function initiateOutboundCall() {
    logger.info('Initiating outbound call');
    const worker = createWorker({
        onCallStarted: (callId, room) => {
            logger.info({ callId, room }, 'Outbound call started');
            activeWorkers.set(callId, worker);
        },
        onCallEnded: (callId, room) => {
            logger.info({ callId, room }, 'Outbound call ended');
            activeWorkers.delete(callId);
        },
        onTranscript: (callId, role, text) => {
            logger.info({ callId, role, text }, 'Transcript');
        },
    });
    const roomName = await worker.createAndJoinRoom('outbound');
    const callId = worker.getCallId();
    return { callId, roomName };
}
export async function endCall(callId) {
    const worker = activeWorkers.get(callId);
    if (worker) {
        await worker.leaveRoom();
    }
}
export function getActiveCallCount() {
    return activeWorkers.size;
}
async function shutdown(signal) {
    logger.info({ signal }, 'Shutting down worker');
    // End all active calls
    const endPromises = Array.from(activeWorkers.values()).map((worker) => worker.leaveRoom());
    await Promise.all(endPromises);
    await closeRedisClient();
    logger.info('Worker shutdown complete');
    process.exit(0);
}
main().catch((error) => {
    logger.error({ error }, 'Worker crashed');
    process.exit(1);
});
//# sourceMappingURL=agent-worker.js.map