// Object storage adapter (ADR-000: SeaweedFS through its S3 API). Objects are private; browsers only
// get short-lived presigned GET URLs, signed for the public (browser-facing) endpoint.
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';

/** Longest validity of a download URL (security rules: short-lived signed URLs). */
export const MAX_URL_SECONDS = 300;

export interface ObjectStoreConfig {
  /** Endpoint the server talks to, e.g. http://seaweedfs:8333. */
  endpoint: string;
  /** Endpoint browsers reach; download URLs are signed for it. Defaults to `endpoint`. */
  publicUrl?: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface ObjectStore {
  ensureBucket(): Promise<void>;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Streams a body of known length (files too large for memory, e.g. meeting recordings). */
  putStream(
    key: string,
    body: Readable,
    input: { length: number; contentType: string },
  ): Promise<void>;
  getStream(key: string): Promise<{ body: Readable; length: number }>;
  remove(key: string): Promise<void>;
  downloadUrl(key: string, input: { fileName: string; seconds: number }): Promise<string>;
}

function client(endpoint: string, config: ObjectStoreConfig) {
  return new S3Client({
    endpoint,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
}

export interface StoredObject {
  key: string;
  size: number;
  etag: string;
}

/** Every object of the bucket, page by page (the backup agent's mirror, T-413). */
export async function* listObjects(config: ObjectStoreConfig): AsyncGenerator<StoredObject> {
  const s3 = client(config.endpoint, config);
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: config.bucket, ContinuationToken: token }),
    );
    for (const item of page.Contents ?? [])
      if (item.Key) yield { key: item.Key, size: item.Size ?? 0, etag: item.ETag ?? '' };
    token = page.NextContinuationToken;
  } while (token);
}

/** RFC 6266 attachment header with a UTF-8 file name (Persian names survive). */
function disposition(fileName: string) {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

function streams(s3: S3Client, Bucket: string): Pick<ObjectStore, 'putStream' | 'getStream'> {
  return {
    async putStream(key, body, { length, contentType }) {
      await s3.send(
        new PutObjectCommand({
          Bucket,
          Key: key,
          Body: body,
          ContentLength: length,
          ContentType: contentType,
        }),
      );
    },
    async getStream(key) {
      const object = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
      // In Node the SDK answers with an http.IncomingMessage, which is a Readable.
      if (!(object.Body instanceof Readable)) throw new Error(`object ${key} has no stream body`);
      return { body: object.Body, length: object.ContentLength ?? 0 };
    },
  };
}

export function objectStore(config: ObjectStoreConfig): ObjectStore {
  const s3 = client(config.endpoint, config);
  const signer = client(config.publicUrl ?? config.endpoint, config);
  const Bucket = config.bucket;
  return {
    async ensureBucket() {
      try {
        await s3.send(new HeadBucketCommand({ Bucket }));
      } catch {
        await s3.send(new CreateBucketCommand({ Bucket }));
      }
    },
    async put(key, body, contentType) {
      await s3.send(
        new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }),
      );
    },
    async get(key) {
      const object = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
      if (!object.Body) throw new Error(`object ${key} has no body`);
      return Buffer.from(await object.Body.transformToByteArray());
    },
    ...streams(s3, Bucket),
    async remove(key) {
      await s3.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    async downloadUrl(key, { fileName, seconds }) {
      const command = new GetObjectCommand({
        Bucket,
        Key: key,
        ResponseContentDisposition: disposition(fileName),
      });
      return getSignedUrl(signer, command, { expiresIn: Math.min(seconds, MAX_URL_SECONDS) });
    },
  };
}
