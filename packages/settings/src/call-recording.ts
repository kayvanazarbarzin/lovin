// How long a call recording is kept (T-218, ADR-005 §CTI 6). Owner default: 180 days, changeable by
// the tenant admin; the value applies to recordings collected after the change.
import { z } from 'zod';

export const RECORDING_RETENTION_KEY = 'cti.recording_retention_days';
export const RECORDING_RETENTION_DEFAULT = 180;
export const recordingRetentionSchema = z.int().min(1).max(3650);
