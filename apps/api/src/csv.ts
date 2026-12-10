// A small RFC 4180 reader for CSV imports (T-329 costs, T-402 golden sets): comma-separated
// cells, double-quoted cells with "" escapes and line breaks inside, CRLF or LF, a leading BOM.
// Each record keeps the line it starts on (the spreadsheet row users see), so errors can name it.
// Blank lines are skipped.

export interface CsvRecord {
  line: number;
  cells: string[];
}

export class CsvSyntaxError extends Error {
  readonly line: number;
  constructor(line: number) {
    super('unterminated_quote');
    this.line = line;
  }
}

export function parseCsv(text: string): CsvRecord[] {
  const input = text.replace(/^\uFEFF/, '');
  const records: CsvRecord[] = [];
  let state = { cells: [] as string[], cell: '', quoted: false, line: 1, start: 1 };
  const endRecord = () => {
    const cells = [...state.cells, state.cell];
    if (cells.length > 1 || cells[0] !== '') records.push({ line: state.start, cells });
    state = { cells: [], cell: '', quoted: false, line: state.line + 1, start: state.line + 1 };
  };
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    const next = input[index + 1];
    if (state.quoted) {
      if (char === '"' && next === '"') index += 1;
      if (char === '"' && next !== '"') state.quoted = false;
      else state.cell += char;
      if (char === '\n') state.line += 1;
    } else if (char === '"' && state.cell === '') state.quoted = true;
    else if (char === ',') {
      state.cells.push(state.cell);
      state.cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && next === '\n') index += 1;
      endRecord();
    } else state.cell += char;
  }
  if (state.quoted) throw new CsvSyntaxError(state.start);
  endRecord();
  return records;
}
