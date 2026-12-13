// Why `pnpm plugin:install` refused a bundle. Nothing is recorded or written before every check passed.
export type RefusalCode =
  | 'BUNDLE_INCOMPLETE'
  | 'UNSIGNED'
  | 'MANIFEST_INVALID'
  | 'PUBLISHER_UNTRUSTED'
  | 'SIGNATURE_INVALID'
  | 'IMAGE_DIGEST_MISMATCH'
  | 'SBOM_MISMATCH'
  | 'LICENSE_NOT_ALLOWED'
  /** The image declares something the sandbox cannot contain (VOLUME paths). */
  | 'IMAGE_NOT_ALLOWED'
  /** A reinstall would change what enabled tenants approved (client key, a granted permission). */
  | 'PLUGIN_IN_USE'
  /** The manifest declares UI slots but no `--ui-origin` was given, or it is not a bare origin. */
  | 'UI_ORIGIN_REQUIRED'
  | 'UI_ORIGIN_INVALID'
  /** The manifest declares a channel adapter but Lavin's channel ingress URL is not configured. */
  | 'CHANNEL_URL_REQUIRED';

export class PluginRefusedError extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'PluginRefusedError';
    this.code = code;
  }
}

export const refuse = (code: RefusalCode, detail: string): never => {
  throw new PluginRefusedError(code, detail);
};
