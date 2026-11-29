// File services from the environment (API and worker share it; values never logged). Without
// S3_ENDPOINT attachments are off; without CLAMAV_HOST no scanner is deployed.
import { z } from 'zod';
import type { ClamdConfig } from './scan.ts';
import type { ObjectStoreConfig } from './store.ts';

const envSchema = z.object({
  S3_ENDPOINT: z.url().optional(),
  // Browser-facing address of the same store; presigned URLs are signed for it.
  S3_PUBLIC_URL: z.url().optional(),
  S3_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{2,62}$/)
    .default('lavin'),
  S3_ACCESS_KEY: z.string().min(1).optional(),
  S3_SECRET_KEY: z.string().min(1).optional(),
  CLAMAV_HOST: z.string().min(1).optional(),
  CLAMAV_PORT: z.coerce.number().int().positive().default(3310),
});

export interface FileConfig {
  store: ObjectStoreConfig;
  clamd: ClamdConfig | null;
}

export function loadFileConfig(env: NodeJS.ProcessEnv): FileConfig | null {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`invalid file storage environment: ${names} (see env.example)`);
  }
  const e = parsed.data;
  if (!e.S3_ENDPOINT) return null;
  if (!e.S3_ACCESS_KEY || !e.S3_SECRET_KEY)
    throw new Error('invalid file storage environment: S3_ACCESS_KEY, S3_SECRET_KEY');
  return {
    store: {
      endpoint: e.S3_ENDPOINT,
      ...(e.S3_PUBLIC_URL ? { publicUrl: e.S3_PUBLIC_URL } : {}),
      bucket: e.S3_BUCKET,
      accessKeyId: e.S3_ACCESS_KEY,
      secretAccessKey: e.S3_SECRET_KEY,
    },
    clamd: e.CLAMAV_HOST ? { host: e.CLAMAV_HOST, port: e.CLAMAV_PORT } : null,
  };
}
