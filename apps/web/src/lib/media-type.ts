// Media types of uploads by file extension (knowledge files, assets, task attachments): browsers
// leave some files untyped, so the page sends the type the API expects for the file's name.
export type MediaTypes = Readonly<Record<string, string>>;

/** The media type for a file name by its extension; null without an extension or when not listed. */
export function mediaTypeIn(types: MediaTypes, fileName: string): string | null {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return null;
  return types[fileName.slice(dot + 1).toLowerCase()] ?? null;
}

/** The `accept` list of a file input for these types. */
export function acceptOf(types: MediaTypes): string {
  return Object.keys(types)
    .map((extension) => `.${extension}`)
    .join(',');
}
