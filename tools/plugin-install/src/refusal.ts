// Why `pnpm plugin:install` refused a bundle. Nothing is loaded or written before every check passed.
export type RefusalCode =
  | 'BUNDLE_INCOMPLETE'
  | 'UNSIGNED'
  | 'MANIFEST_INVALID'
  | 'PUBLISHER_UNTRUSTED'
  | 'SIGNATURE_INVALID'
  | 'IMAGE_DIGEST_MISMATCH'
  | 'SBOM_MISMATCH'
  | 'LICENSE_NOT_ALLOWED';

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
