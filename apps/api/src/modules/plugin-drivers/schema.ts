// Shapes shared by the plugin registry (/admin/plugins) and the channel and PBX admin routes that
// let a plugin drive an account or a connection (T-551).
import { z } from 'zod';

const PLUGIN_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*){1,3}$/;

/** An installed plugin's id as manifests carry it (`<publisher>.<name>`). */
export const pluginId = z.string().max(100).regex(PLUGIN_ID);

/** A secret shared with a plugin (channel signing/webhook, PBX events/control): printable ASCII
 * without spaces, so it survives being pasted into the plugin's configuration. */
export const pluginSecret = z.string().regex(/^[\x21-\x7e]{32,256}$/);

/** A plugin an admin may pick as a channel or PBX driver. */
export const adapterPluginView = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  publisher: z.string(),
  capabilities: z.array(z.string()),
});
