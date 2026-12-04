import * as XLSX from 'xlsx';
import * as pdfjsLib from 'pdfjs-dist';
import { parseBankTransactions, type BankFileFormat } from './bank-parser.ts';

import {
  parseAmount,
  type AmountStatus,
  type RecordRow,
} from './comparison.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../node_modules/pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();

const REQUIRED_HEADERS = [
  'invoice_number',
  'customer_name',
  'invoice_date',
  'total_amount',
] as const;

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let closedQuote = false;
  const source = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];

    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        cell += char;
      }
    } else if (closedQuote && (char === ' ' || char === '\t')) {
      continue;
    } else if (closedQuote && char === ',') {
      row.push(cell); cell = ''; closedQuote = false;
    } else if (closedQuote && (char === '\n' || char === '\r')) {
      row.push(cell); cell = ''; closedQuote = false;
      if (row.some((value) => value.trim() !== '')) rows.push(row);
      row = [];
      if (char === '\r' && source[i + 1] === '\n') i += 1;
    } else if (closedQuote) {
      throw new Error(`Unexpected character after a quoted field at character ${i + 1}. Use a comma or line break after the closing quote.`);
    } else if (char === '"') {
      if (cell.length) throw new Error(`Unexpected quote at character ${i + 1}. Check that fields containing quotes are enclosed in quotes.`);
      quoted = true;
    } else if (char === ',') {
      row.push(cell); cell = '';
    } else if (char === '\n' || char === '\r') {
      row.push(cell); cell = '';
      if (row.some((value) => value.trim() !== '')) rows.push(row);
      row = [];
      if (char === '\r' && source[i + 1] === '\n') i += 1;
    } else {
      cell += char;
    }
  }

  if (quoted) throw new Error('A quoted field was never closed. Check for an unmatched double quote.');
  row.push(cell);
  if (row.some((value) => value.trim() !== '')) rows.push(row);
  if (!rows.length) throw new Error('The file is empty. Choose a CSV with a header row and invoice data.');
  return rows;
}

function parseTabularRows(parsed: string[][]): RecordRow[] {
  if (!parsed.length) {
    throw new Error('The file is empty. Choose a file with a header row and invoice data.');
  }

  const headers = parsed[0].map((header) => header.trim().toLowerCase());
  const absent = REQUIRED_HEADERS.filter((header) => !headers.includes(header));

  if (absent.length) {
    throw new Error(`Missing required column${absent.length > 1 ? 's' : ''}: ${absent.join(', ')}. Add these exact headers to the first row, then try again.`);
  }

  const positions = Object.fromEntries(
    REQUIRED_HEADERS.map((header) => [header, headers.indexOf(header)])
  ) as Record<typeof REQUIRED_HEADERS[number], number>;

  return parsed.slice(1).map((cells, index) => {
    const number = (cells[positions.invoice_number] ?? '').trim();
    const customer = (cells[positions.customer_name] ?? '').trim();
    const date = (cells[positions.invoice_date] ?? '').trim();
    const amountText = cells[positions.total_amount] ?? '';
    const cents = parseAmount(amountText);
    const amountStatus: AmountStatus = !amountText.trim()
      ? 'blank'
      : cents === null ? 'invalid' : 'valid';

    const issues: string[] = [];
    if (cells.length !== parsed[0].length) {
      issues.push(`This row has ${cells.length} fields, but the header defines ${parsed[0].length} columns. Check the source row.`);
    }
    if (!number) issues.push('Invoice number is missing, so this record cannot be matched reliably.');
    if (!customer) issues.push('Customer name is missing. Confirm the source record.');
    if (amountStatus === 'blank') {
      issues.push('The total_amount value is blank. Enter or verify a numeric amount before relying on the comparison.');
    }
    if (amountStatus === 'invalid') {
      issues.push(`The total_amount value "${amountText}" is not a valid numeric or supported currency amount. Correct or verify it before relying on the comparison.`);
    }

    return {
      number,
      key: number.toLowerCase(),
      customer,
      date,
      amountText,
      amountStatus,
      cents,
      issues,
      sourceIndex: index + 2,
    };
  });
}

function parseFile(text: string): RecordRow[] {
  return parseTabularRows(parseCsv(text));
}

type PositionedText = {
  str: string;
  x: number;
  y: number;
  width: number;
};

type PdfLine = {
  y: number;
  items: PositionedText[];
};

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '_');
}

function groupPdfLines(items: PositionedText[]): PdfLine[] {
  const lines: PdfLine[] = [];

  for (const item of items) {
    let line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 2.5);

    if (!line) {
      line = { y: item.y, items: [] };
      lines.push(line);
    }

    line.items.push(item);
  }

  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
  }

  return lines.sort((a, b) => b.y - a.y);
}

function isPdfHeaderLine(line: PdfLine): boolean {
  const values = line.items.map((item) => normalizeHeader(item.str));
  return REQUIRED_HEADERS.every((header) => values.includes(header));
}

function mapPdfLineToRow(
  line: PdfLine,
  headerCenters: number[]
): string[] {
  const cells = REQUIRED_HEADERS.map(() => [] as string[]);

  for (const item of line.items) {
    const center = item.x + item.width / 2;
    let nearestIndex = 0;
    let nearestDistance = Infinity;

    headerCenters.forEach((headerCenter, index) => {
      const distance = Math.abs(center - headerCenter);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestIndex = index;
      }
    });

    if (item.str.trim()) {
      cells[nearestIndex].push(item.str.trim());
    }
  }

  return cells.map((parts) => parts.join(' ').trim());
}

async function parsePdf(file: File): Promise<RecordRow[]> {
  const document = await pdfjsLib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
  }).promise;

  const pages: PdfLine[][] = [];

  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();

    const positionedItems: PositionedText[] = [];

    for (const rawItem of content.items as Array<{
      str?: string;
      transform?: number[];
      width?: number;
    }>) {
      if (!rawItem.str?.trim() || !rawItem.transform) continue;

      positionedItems.push({
        str: rawItem.str,
        x: rawItem.transform[4] ?? 0,
        y: rawItem.transform[5] ?? 0,
        width: rawItem.width ?? 0,
      });
    }

    pages.push(groupPdfLines(positionedItems));
  }

  let headerPage = -1;
  let headerLineIndex = -1;

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const index = pages[pageIndex].findIndex(isPdfHeaderLine);
    if (index !== -1) {
      headerPage = pageIndex;
      headerLineIndex = index;
      break;
    }
  }

  if (headerPage === -1) {
    throw new Error(
      'No recognizable invoice table was found. The PDF must contain the headers invoice_number, customer_name, invoice_date and total_amount as selectable text.'
    );
  }

  const headerLine = pages[headerPage][headerLineIndex];
  const headerCenters = REQUIRED_HEADERS.map((header) => {
    const item = headerLine.items.find(
      (candidate) => normalizeHeader(candidate.str) === header
    )!;
    return item.x + item.width / 2;
  });

  const parsed: string[][] = [[...REQUIRED_HEADERS]];

  for (let pageIndex = headerPage; pageIndex < pages.length; pageIndex += 1) {
    const startIndex = pageIndex === headerPage ? headerLineIndex + 1 : 0;

    for (const line of pages[pageIndex].slice(startIndex)) {
      if (isPdfHeaderLine(line)) continue;

      const cells = mapPdfLineToRow(line, headerCenters);

      // Ignore page titles, footers and other lines without an invoice number.
      if (!cells[0] || cells.filter((cell) => cell.trim() !== '').length < 2) continue;

      parsed.push(cells);
    }
  }

  if (parsed.length === 1) {
    throw new Error('The PDF table headers were found, but no invoice records could be extracted.');
  }

  return parseTabularRows(parsed);
}

export async function parseUploadedFile(
  file: File
): Promise<{ rows: RecordRow[]; format: 'csv' | 'xlsx' | 'xls' | 'pdf' }> {
  const extension = file.name.split('.').pop()?.toLowerCase();

  if (extension === 'csv') {
    return { rows: parseFile(await file.text()), format: 'csv' };
  }

  if (extension === 'pdf') {
    return { rows: await parsePdf(file), format: 'pdf' };
  }

  if (extension !== 'xlsx' && extension !== 'xls') {
    throw new Error('Supported formats at this stage are .csv, .xlsx, .xls and text-based .pdf.');
  }

  const workbook = XLSX.read(await file.arrayBuffer(), {
    type: 'array',
    cellDates: false,
  });
  const firstSheetName = workbook.SheetNames[0];

  if (!firstSheetName) {
    throw new Error('This Excel workbook does not contain a worksheet.');
  }

  const worksheet = workbook.Sheets[firstSheetName];
  const values = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: '',
    raw: false,
    dateNF: 'yyyy-mm-dd',
  }) as unknown[][];
  const parsed = values.map((row) => row.map((cell) => String(cell ?? '')));

  return { rows: parseTabularRows(parsed), format: extension };
}




export async function parseUploadedBankFile(
  file: File
): Promise<{
  rows: import('./bank-parser.ts').BankTransaction[];
  format: BankFileFormat;
}> {
  const extension = file.name.split('.').pop()?.toLowerCase();

  if (
    extension !== 'ofx' &&
    extension !== 'qbo' &&
    extension !== 'qfx' &&
    extension !== 'mt940' &&
    extension !== 'bai2'
  ) {
    throw new Error('Supported bank formats at this stage are .ofx, .qbo, .qfx, .mt940 and .bai2.');
  }

  const format: BankFileFormat = extension;
  const rows = parseBankTransactions(await file.text(), format);

  return { rows, format };
}
