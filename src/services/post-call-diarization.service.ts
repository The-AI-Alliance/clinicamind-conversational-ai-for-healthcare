import { getPyannoteClient, type DiarizationOptions, type DiarizationResult } from './pyannote.client.js';
import { getStorageService } from '../recording/storage.service.js';
import { getConfig } from '../config/config.js';
import { Call } from '../db/models/call.model.js';
import { connectMongoDB, isMongoConnected } from '../db/mongoose.js';
import { createChildLogger } from '../observability/logger.js';

const logger = createChildLogger({ module: 'post-call-diarization' });

/**
 * Run post-call speaker diarization (fire-and-forget).
 *
 * Flow:
 * 1. Prepare audio URL (cloud: upload to pyannote media; self-hosted: presigned MinIO URL)
 * 2. Submit diarization job
 * 3. Poll until complete
 * 4. Align segments with transcript and update MongoDB
 */
export async function processPostCallDiarization(
  callId: string,
  recordingKey: string,
  options?: DiarizationOptions
): Promise<void> {
  const client = getPyannoteClient();
  if (!client) {
    logger.debug({ callId }, 'Pyannote not configured, skipping post-call diarization');
    return;
  }

  const config = getConfig();
  const mode = config.pyannote!.mode;

  logger.info({ callId, recordingKey, mode }, 'Starting post-call diarization');

  // Step 1: Prepare audio URL based on mode
  let audioUrl: string;
  const storage = getStorageService();

  if (mode === 'cloud') {
    // Cloud mode: download from MinIO and upload to pyannote media storage
    const audioBuffer = await storage.download(recordingKey);
    audioUrl = await client.uploadMedia(audioBuffer, callId);
  } else {
    // Self-hosted mode: generate a presigned MinIO URL (1 hour expiry)
    audioUrl = await storage.getSignedUrl(recordingKey, 3600);
  }

  // Step 2: Submit diarization job
  const jobId = await client.submitDiarization(audioUrl, options);

  // Step 3: Poll until complete
  const result = await client.waitForResult(jobId);

  if (result.status !== 'succeeded') {
    logger.warn({ callId, jobId, status: result.status, error: result.error }, 'Diarization job did not succeed');
    return;
  }

  // Step 4: Align and update MongoDB
  await alignAndUpdateCall(callId, result);

  logger.info(
    { callId, jobId, speakerCount: result.speakerCount, segments: result.segments.length },
    'Post-call diarization completed'
  );
}

/**
 * Align pyannote diarization segments with the existing transcript in MongoDB
 * and update the call document with speaker IDs and labels.
 */
async function alignAndUpdateCall(callId: string, result: DiarizationResult): Promise<void> {
  if (!isMongoConnected()) {
    const config = getConfig();
    await connectMongoDB(config.mongodb.url);
  }

  const call = await Call.findOne({ callId });
  if (!call) {
    logger.warn({ callId }, 'Call not found in MongoDB for diarization alignment');
    return;
  }

  if (!call.transcript.length) {
    logger.warn({ callId }, 'Call has no transcript entries to align');
    return;
  }

  // Build a mapping from pyannote speaker labels to integer IDs
  const speakerIdMap = new Map<string, number>();
  for (const seg of result.segments) {
    if (!speakerIdMap.has(seg.speaker)) {
      speakerIdMap.set(seg.speaker, speakerIdMap.size);
    }
  }

  // Determine human-readable labels
  // If only 1 non-agent speaker, use patient name from call context or "Caller"
  const patientName = call.patientName;
  const speakerLabels = new Map<number, string>();

  // Count how many unique pyannote speakers overlap with caller turns
  const callerSpeakerIds = new Set<number>();

  for (const entry of call.transcript) {
    if (entry.speaker !== 'caller') continue;

    const entryStart = entry.timestamp;
    // Estimate end time: use next entry's start or add a default duration
    const entryEnd = entryStart + estimateTurnDuration(entry.text);

    // Find the pyannote segment with the greatest time overlap
    let bestOverlap = 0;
    let bestSpeaker: string | null = null;

    for (const seg of result.segments) {
      const overlapStart = Math.max(entryStart, seg.start);
      const overlapEnd = Math.min(entryEnd, seg.end);
      const overlap = Math.max(0, overlapEnd - overlapStart);

      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestSpeaker = seg.speaker;
      }
    }

    if (bestSpeaker !== null) {
      const speakerId = speakerIdMap.get(bestSpeaker)!;
      callerSpeakerIds.add(speakerId);
      entry.speakerId = speakerId;
    }
  }

  // Assign labels
  if (callerSpeakerIds.size === 1) {
    // Single caller: use patient name if available
    const id = [...callerSpeakerIds][0]!;
    speakerLabels.set(id, patientName || 'Caller');
  } else {
    // Multiple speakers: label them
    let otherCount = 1;
    for (const id of callerSpeakerIds) {
      if (speakerLabels.size === 0) {
        speakerLabels.set(id, patientName || 'Caller');
      } else {
        otherCount++;
        speakerLabels.set(id, `Speaker ${otherCount}`);
      }
    }
  }

  // Apply labels to transcript entries
  for (const entry of call.transcript) {
    if (entry.speakerId !== undefined && speakerLabels.has(entry.speakerId)) {
      entry.speakerLabel = speakerLabels.get(entry.speakerId);
    }
  }

  // Build diarization metadata
  const diarizationMeta = {
    provider: 'pyannote' as const,
    jobId: result.jobId,
    speakerCount: result.speakerCount,
    segmentCount: result.segments.length,
    completedAt: new Date().toISOString(),
  };

  // Update MongoDB
  call.metadata = {
    ...call.metadata,
    diarization: diarizationMeta,
  };
  call.markModified('metadata');
  call.markModified('transcript');

  await call.save();

  logger.info(
    { callId, callerSpeakers: callerSpeakerIds.size, labelsAssigned: speakerLabels.size },
    'Transcript aligned with diarization results'
  );
}

/**
 * Estimate the duration of a transcript turn based on word count.
 * Rough heuristic: ~150 words per minute = 2.5 words per second.
 */
function estimateTurnDuration(text: string): number {
  const wordCount = text.split(/\s+/).filter(Boolean).length;
  return Math.max(1, wordCount / 2.5);
}
