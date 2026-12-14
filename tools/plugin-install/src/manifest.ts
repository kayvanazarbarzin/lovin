// `lavin-plugin.json` (ADR-012 §3): what a plugin is, what it may ask for and where it may connect.
// The publisher signs these exact bytes; the image and the SBOM are bound to the signature by
// their digests. Permissions of the iam and admin modules are never granted to a plugin. Events come
// from Lavin's catalogue (T-546), and each needs its view permission among the plugin's own.
import { PLUGIN_EVENT_TYPES, PLUGIN_EVENTS } from '@lavin/contracts';
import { ADAPTER_CAPABILITIES } from '@lavin/http';
import { z } from 'zod';

// Labels have no double or trailing hyphen, so `id.replaceAll('.', '--')` (compose service and
// network names) is one-to-one.
const LABEL = '[a-z][a-z0-9]*(-[a-z0-9]+)*';
export const PUBLISHER = new RegExp(`^(?=.{1,40}$)${LABEL}$`);
export const PLUGIN_ID = new RegExp(`^(?=.{1,100}$)${LABEL}(\\.${LABEL}){1,3}$`);
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const PERMISSION = /^[a-z_]+\.[a-z_]+\.[a-z_]+$/;
// A DNS name with at least two labels: no IP literals, no single-label (internal) names.
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const FORBIDDEN_MODULES = ['iam.', 'admin.'];
/** The fixed UI slots (T-547): a plugin serves each declared one at `<ui origin>/slots/<slot>`. */
export const SLOTS = [
  'lead.panel',
  'deal.panel',
  'case.panel',
  'settings.section',
  'nav.entry',
] as const;

const unique = (values: readonly string[]) => new Set(values).size === values.length;

/** Drivers the plugin offers over the HTTP adapter contract (T-548), with what each can do. */
const adapters = z
  .strictObject({
    channel: z
      .strictObject({
        capabilities: z.array(z.enum(ADAPTER_CAPABILITIES.channel)).min(1).refine(unique),
      })
      .optional(),
    pbx: z
      .strictObject({ capabilities: z.array(z.enum(ADAPTER_CAPABILITIES.pbx)).refine(unique) })
      .optional(),
  })
  .prefault({});

const resources = z
  .strictObject({
    cpus: z.number().positive().max(2).default(0.5),
    memory_mb: z.number().int().min(32).max(2048).default(256),
  })
  .prefault({});

export const manifestSchema = z
  .strictObject({
    schema: z.literal(1),
    id: z.string().regex(PLUGIN_ID),
    version: z.string().regex(/^\d+\.\d+\.\d+(-[0-9a-z.-]{1,40})?$/),
    name: z.string().trim().min(1).max(100),
    publisher: z.string().regex(PUBLISHER),
    license: z.string().trim().min(1).max(200),
    image: z.strictObject({ digest: z.string().regex(DIGEST) }),
    sbom: z.strictObject({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
    permissions: z.array(z.string().regex(PERMISSION)).max(50).refine(unique).default([]),
    events: z.array(z.enum(PLUGIN_EVENT_TYPES)).refine(unique).default([]),
    slots: z.array(z.enum(SLOTS)).refine(unique).default([]),
    egress: z.array(z.string().regex(HOSTNAME)).max(20).refine(unique).default([]),
    adapters,
    resources,
  })
  .refine((manifest) => manifest.id.startsWith(manifest.publisher + '.'), {
    message: 'the plugin id must start with its publisher',
    path: ['id'],
  })
  .refine(
    (manifest) =>
      manifest.permissions.every((key) => !FORBIDDEN_MODULES.some((name) => key.startsWith(name))),
    { message: 'iam and admin permissions are never granted to a plugin', path: ['permissions'] },
  )
  .refine(
    (manifest) =>
      manifest.events.every((type) =>
        manifest.permissions.includes(PLUGIN_EVENTS[type].permission),
      ),
    { message: 'each event needs its view permission', path: ['events'] },
  );

export type PluginManifest = z.infer<typeof manifestSchema>;

export const hasAdapters = (manifest: PluginManifest) =>
  Boolean(manifest.adapters.channel ?? manifest.adapters.pbx);

/** Lavin calls the plugin on its adapter port: adapter routes and/or event deliveries (T-546). */
export const takesCalls = (manifest: PluginManifest) =>
  hasAdapters(manifest) || manifest.events.length > 0;
