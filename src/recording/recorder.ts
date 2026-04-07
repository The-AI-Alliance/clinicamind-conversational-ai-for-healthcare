import { EgressClient, EncodedFileType, EncodedFileOutput, S3Upload } from 'livekit-server-sdk';
import { getConfig } from '../config/config.js';
import { createChildLogger } from '../observability/logger.js';

const logger = createChildLogger({ module: 'recorder' });

let egressClient: EgressClient | null = null;

export function getEgressClient(): EgressClient {
  if (egressClient) {
    return egressClient;
  }

  const config = getConfig();
  egressClient = new EgressClient(
    config.livekit.url.replace('ws://', 'http://').replace('wss://', 'https://'),
    config.livekit.apiKey,
    config.livekit.apiSecret
  );

  return egressClient;
}

export interface RecordingConfig {
  roomName: string;
  callId: string;
  outputPath?: string;
  fileType?: 'mp4' | 'ogg';
  audioOnly?: boolean;
}

export interface RecordingInfo {
  egressId: string;
  roomName: string;
  callId: string;
  status: 'starting' | 'active' | 'ending' | 'complete' | 'failed';
  startedAt: Date;
  endedAt?: Date;
  filePath?: string;
  fileSize?: number;
  duration?: number;
  error?: string;
}

const activeRecordings = new Map<string, RecordingInfo>();

export async function startRecording(config: RecordingConfig): Promise<RecordingInfo> {
  const appConfig = getConfig();
  const client = getEgressClient();

  // Note: bucket is already named "recordings", so don't add recordings/ prefix
  const outputPath =
    config.outputPath ?? `${config.callId}/${Date.now()}`;
  const fileExtension = config.fileType === 'ogg' ? '.ogg' : '.mp4';
  const filepath = `${outputPath}${fileExtension}`;

  logger.info({ roomName: config.roomName, callId: config.callId, filepath, bucket: appConfig.s3.bucket }, 'Starting recording');

  try {
    const fileType = config.fileType === 'ogg' ? EncodedFileType.OGG : EncodedFileType.MP4;

    // Create S3Upload configuration
    const s3Upload = new S3Upload({
      accessKey: appConfig.s3.accessKey || 'minioadmin',
      secret: appConfig.s3.secretKey || 'minioadmin',
      region: appConfig.s3.region,
      endpoint: appConfig.s3.endpoint,
      bucket: appConfig.s3.bucket,
      forcePathStyle: true,
    });

    // Create EncodedFileOutput with S3 upload destination
    const fileOutput = new EncodedFileOutput({
      fileType,
      filepath,
      disableManifest: true,
      output: {
        case: 's3',
        value: s3Upload,
      },
    });

    const egress = await client.startRoomCompositeEgress(
      config.roomName,
      fileOutput,
      {
        audioOnly: config.audioOnly ?? true,
      }
    );

    const recordingInfo: RecordingInfo = {
      egressId: egress.egressId,
      roomName: config.roomName,
      callId: config.callId,
      status: 'starting',
      startedAt: new Date(),
      filePath: outputPath,
    };

    activeRecordings.set(egress.egressId, recordingInfo);

    logger.info(
      { egressId: egress.egressId, roomName: config.roomName },
      'Recording started'
    );

    return recordingInfo;
  } catch (error) {
    logger.error({ error, roomName: config.roomName }, 'Failed to start recording');

    return {
      egressId: '',
      roomName: config.roomName,
      callId: config.callId,
      status: 'failed',
      startedAt: new Date(),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function stopRecording(egressId: string): Promise<RecordingInfo | null> {
  const client = getEgressClient();
  const recordingInfo = activeRecordings.get(egressId);

  if (!recordingInfo) {
    logger.warn({ egressId }, 'Recording not found');
    return null;
  }

  logger.info({ egressId }, 'Stopping recording');

  try {
    const egress = await client.stopEgress(egressId);

    recordingInfo.status = 'ending';
    recordingInfo.endedAt = new Date();

    if (egress.fileResults && egress.fileResults.length > 0) {
      const fileResult = egress.fileResults[0]!;
      recordingInfo.filePath = fileResult.filename;
      recordingInfo.fileSize = Number(fileResult.size);
      recordingInfo.duration = Number(fileResult.duration) / 1e9;
    }

    logger.info({ egressId, filePath: recordingInfo.filePath }, 'Recording stopped');

    return recordingInfo;
  } catch (error) {
    logger.error({ error, egressId }, 'Failed to stop recording');
    recordingInfo.status = 'failed';
    recordingInfo.error = error instanceof Error ? error.message : String(error);
    return recordingInfo;
  }
}

export async function getRecordingStatus(egressId: string): Promise<RecordingInfo | null> {
  const client = getEgressClient();
  const recordingInfo = activeRecordings.get(egressId);

  if (!recordingInfo) {
    return null;
  }

  try {
    const egresses = await client.listEgress({ egressId });

    if (egresses.length === 0) {
      return recordingInfo;
    }

    const egress = egresses[0]!;

    switch (egress.status) {
      case 0:
        recordingInfo.status = 'starting';
        break;
      case 1:
        recordingInfo.status = 'active';
        break;
      case 2:
        recordingInfo.status = 'ending';
        break;
      case 3:
        recordingInfo.status = 'complete';
        if (egress.fileResults && egress.fileResults.length > 0) {
          const fileResult = egress.fileResults[0]!;
          recordingInfo.filePath = fileResult.filename;
          recordingInfo.fileSize = Number(fileResult.size);
          recordingInfo.duration = Number(fileResult.duration) / 1e9;
        }
        activeRecordings.delete(egressId);
        break;
      case 4:
        recordingInfo.status = 'failed';
        recordingInfo.error = egress.error;
        activeRecordings.delete(egressId);
        break;
    }

    return recordingInfo;
  } catch (error) {
    logger.error({ error, egressId }, 'Failed to get recording status');
    return recordingInfo;
  }
}

export async function listActiveRecordings(): Promise<RecordingInfo[]> {
  return Array.from(activeRecordings.values());
}
