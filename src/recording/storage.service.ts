import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  CopyObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getConfig } from '../config/config.js';
import { createChildLogger } from '../observability/logger.js';

const logger = createChildLogger({ module: 'storage-service' });

let s3Client: S3Client | null = null;

export function getS3Client(): S3Client {
  if (s3Client) {
    return s3Client;
  }

  const config = getConfig();

  // S3 credentials are optional - use defaults for local MinIO development
  const accessKeyId = config.s3.accessKey || 'minioadmin';
  const secretAccessKey = config.s3.secretKey || 'minioadmin';

  s3Client = new S3Client({
    endpoint: config.s3.endpoint,
    region: config.s3.region,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
    forcePathStyle: true,
  });

  return s3Client;
}

export interface StorageObject {
  key: string;
  size: number;
  lastModified: Date;
  etag: string;
}

export interface UploadResult {
  key: string;
  bucket: string;
  etag: string;
  location: string;
}

export class StorageService {
  private client: S3Client;
  private bucket: string;

  constructor() {
    this.client = getS3Client();
    this.bucket = getConfig().s3.bucket;
  }

  async upload(
    key: string,
    data: Buffer | string,
    contentType?: string
  ): Promise<UploadResult> {
    logger.debug({ key, bucket: this.bucket }, 'Uploading object');

    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: typeof data === 'string' ? Buffer.from(data) : data,
      ContentType: contentType ?? 'application/octet-stream',
    });

    const result = await this.client.send(command);

    logger.info({ key, bucket: this.bucket, etag: result.ETag }, 'Object uploaded');

    return {
      key,
      bucket: this.bucket,
      etag: result.ETag ?? '',
      location: `${getConfig().s3.endpoint}/${this.bucket}/${key}`,
    };
  }

  async download(key: string): Promise<Buffer> {
    logger.debug({ key, bucket: this.bucket }, 'Downloading object');

    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });

    const result = await this.client.send(command);

    if (!result.Body) {
      throw new Error(`Object not found: ${key}`);
    }

    const chunks: Uint8Array[] = [];
    for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }

    logger.info({ key, bucket: this.bucket }, 'Object downloaded');

    return Buffer.concat(chunks);
  }

  /**
   * Normalize S3 key by stripping any S3 URI prefix or bucket name
   * Handles formats like:
   * - "recordings/callId/file.ogg" (already normalized)
   * - "s3://bucket/recordings/callId/file.ogg" (S3 URI with double slash)
   * - "s3:/bucket/recordings/callId/file.ogg" (S3 URI with single slash - egress format)
   * - "/bucket/recordings/callId/file.ogg" (absolute path)
   */
  private normalizeKey(key: string): string {
    let normalizedKey = key;

    // Strip s3:// or s3:/ prefix and bucket name
    if (normalizedKey.startsWith('s3://')) {
      // Format: s3://bucket/key
      const withoutProtocol = normalizedKey.substring(5);
      const slashIndex = withoutProtocol.indexOf('/');
      if (slashIndex > -1) {
        normalizedKey = withoutProtocol.substring(slashIndex + 1);
      }
    } else if (normalizedKey.startsWith('s3:/')) {
      // Format: s3:/bucket/key (single slash - egress sometimes uses this)
      const withoutProtocol = normalizedKey.substring(4);
      const slashIndex = withoutProtocol.indexOf('/');
      if (slashIndex > -1) {
        normalizedKey = withoutProtocol.substring(slashIndex + 1);
      }
    }

    // Strip leading bucket name if present (handles duplicate like recordings/recordings/)
    while (normalizedKey.startsWith(`${this.bucket}/`)) {
      normalizedKey = normalizedKey.substring(this.bucket.length + 1);
    }

    // Strip leading slash
    if (normalizedKey.startsWith('/')) {
      normalizedKey = normalizedKey.substring(1);
    }

    logger.debug({ original: key, normalized: normalizedKey }, 'Normalized S3 key');

    return normalizedKey;
  }

  async getSignedUrl(key: string, expiresIn = 3600): Promise<string> {
    const normalizedKey = this.normalizeKey(key);

    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: normalizedKey,
    });

    const url = await getSignedUrl(this.client, command, { expiresIn });

    logger.debug({ key, normalizedKey, expiresIn }, 'Generated signed URL');

    return url;
  }

  async delete(key: string): Promise<void> {
    logger.debug({ key, bucket: this.bucket }, 'Deleting object');

    const command = new DeleteObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });

    await this.client.send(command);

    logger.info({ key, bucket: this.bucket }, 'Object deleted');
  }

  async exists(key: string): Promise<boolean> {
    try {
      const command = new HeadObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });

      await this.client.send(command);
      return true;
    } catch {
      return false;
    }
  }

  async getMetadata(key: string): Promise<StorageObject | null> {
    try {
      const command = new HeadObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });

      const result = await this.client.send(command);

      return {
        key,
        size: result.ContentLength ?? 0,
        lastModified: result.LastModified ?? new Date(),
        etag: result.ETag ?? '',
      };
    } catch {
      return null;
    }
  }

  async list(prefix: string, maxKeys = 1000): Promise<StorageObject[]> {
    const command = new ListObjectsV2Command({
      Bucket: this.bucket,
      Prefix: prefix,
      MaxKeys: maxKeys,
    });

    const result = await this.client.send(command);

    return (
      result.Contents?.map((obj) => ({
        key: obj.Key ?? '',
        size: obj.Size ?? 0,
        lastModified: obj.LastModified ?? new Date(),
        etag: obj.ETag ?? '',
      })) ?? []
    );
  }

  async copy(sourceKey: string, destinationKey: string): Promise<UploadResult> {
    logger.debug(
      { sourceKey, destinationKey, bucket: this.bucket },
      'Copying object'
    );

    const command = new CopyObjectCommand({
      Bucket: this.bucket,
      CopySource: `${this.bucket}/${sourceKey}`,
      Key: destinationKey,
    });

    const result = await this.client.send(command);

    logger.info(
      { sourceKey, destinationKey, bucket: this.bucket },
      'Object copied'
    );

    return {
      key: destinationKey,
      bucket: this.bucket,
      etag: result.CopyObjectResult?.ETag ?? '',
      location: `${getConfig().s3.endpoint}/${this.bucket}/${destinationKey}`,
    };
  }

  async uploadTranscript(
    callId: string,
    transcript: Array<{ role: string; content: string; timestamp: string }>
  ): Promise<UploadResult> {
    const key = `transcripts/${callId}/${Date.now()}.json`;
    const data = JSON.stringify({ callId, transcript, createdAt: new Date().toISOString() }, null, 2);

    return this.upload(key, data, 'application/json');
  }

  async uploadRecordingMetadata(
    callId: string,
    metadata: Record<string, unknown>
  ): Promise<UploadResult> {
    const key = `recordings/${callId}/metadata.json`;
    const data = JSON.stringify({ ...metadata, callId, createdAt: new Date().toISOString() }, null, 2);

    return this.upload(key, data, 'application/json');
  }
}

let storageServiceInstance: StorageService | null = null;

export function getStorageService(): StorageService {
  if (!storageServiceInstance) {
    storageServiceInstance = new StorageService();
  }
  return storageServiceInstance;
}
