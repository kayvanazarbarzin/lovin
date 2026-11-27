// Asterisk Manager Interface wire format: `Key: Value` lines (CRLF), a blank line ends a message.
// Values are kept as strings; the first occurrence of a key wins.
export type AmiMessage = Record<string, string>;

/** Splits complete messages off the buffer; `rest` waits for more bytes. */
export function parseMessages(buffer: string): { messages: AmiMessage[]; rest: string } {
  const messages: AmiMessage[] = [];
  let rest = buffer;
  for (let end = rest.indexOf('\r\n\r\n'); end >= 0; end = rest.indexOf('\r\n\r\n')) {
    const block = rest.slice(0, end);
    rest = rest.slice(end + 4);
    const message: AmiMessage = {};
    for (const line of block.split('\r\n')) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const key = line.slice(0, colon).trim();
      message[key] ??= line.slice(colon + 1).trim();
    }
    if (Object.keys(message).length) messages.push(message);
  }
  return { messages, rest };
}

/** Serializes an action; CR/LF inside values would inject headers, so they are refused. */
export function formatAction(fields: AmiMessage): string {
  const lines = Object.entries(fields).map(([key, value]) => {
    if (/[\r\n]/.test(key + value)) throw new Error('AMI field contains a line break');
    return `${key}: ${value}`;
  });
  return lines.join('\r\n') + '\r\n\r\n';
}
