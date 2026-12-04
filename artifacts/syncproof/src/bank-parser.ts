import { parseAmount, type AmountStatus } from './comparison.ts';

export type BankFileFormat = 'ofx' | 'qbo' | 'qfx' | 'mt940' | 'bai2';

export type BankTransaction = {
  reference: string;
  date: string;
  amountText: string;
  amountStatus: AmountStatus;
  cents: number | null;
  description: string;
  transactionType: string;
  sourceIndex: number;
};

function readTag(block: string, tag: string): string {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = block.match(new RegExp(`<${escaped}>([^<\\r\\n]*)`, 'i'));
  return match?.[1]?.trim() ?? '';
}

function normalizeOfxDate(value: string): string {
  const match = value.match(/^(\d{4})(\d{2})(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : value;
}

export function parseOfxTransactions(text: string): BankTransaction[] {
  const source = text.replace(/^\uFEFF/, '');
  const blocks = [...source.matchAll(
    /<STMTTRN\b[^>]*>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN\b|<LEDGERBAL\b|<\/BANKTRANLIST\b|<\/?OFX\b|$))/gi
  )];

  if (!blocks.length) {
    throw new Error('No OFX bank transactions were found. Check that the file contains STMTTRN transaction records.');
  }

  return blocks.map((match, index) => {
    const block = match[1];
    const amountText = readTag(block, 'TRNAMT');
    const cents = parseAmount(amountText);
    const amountStatus: AmountStatus = !amountText
      ? 'blank'
      : cents === null ? 'invalid' : 'valid';

    return {
      reference:
        readTag(block, 'FITID') ||
        readTag(block, 'REFNUM') ||
        readTag(block, 'CHECKNUM'),
      date: normalizeOfxDate(readTag(block, 'DTPOSTED')),
      amountText,
      amountStatus,
      cents,
      description: [
        readTag(block, 'NAME'),
        readTag(block, 'MEMO'),
      ].filter(Boolean).join(' \u2014 '),
      transactionType: readTag(block, 'TRNTYPE'),
      sourceIndex: index + 1,
    };
  });
}

function normalizeMt940Date(value: string): string {
  const match = value.match(/^(\d{2})(\d{2})(\d{2})$/);
  if (!match) return '';

  const year = Number(match[1]);
  const fullYear = year >= 50 ? 1900 + year : 2000 + year;

  return `${fullYear}-${match[2]}-${match[3]}`;
}

export function parseMt940Transactions(text: string): BankTransaction[] {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = source.split('\n');
  const transactions: BankTransaction[] = [];

  let current: BankTransaction | null = null;
  let descriptionLines: string[] = [];
  let inDescription = false;

  const saveCurrent = () => {
    if (!current) return;
    current.description = descriptionLines.join(' ').replace(/\s+/g, ' ').trim();
    transactions.push(current);
    current = null;
    descriptionLines = [];
    inDescription = false;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith(':61:')) {
      saveCurrent();

      const value = line.slice(4).trim();
      const match = value.match(
        /^(\d{6})(?:\d{4})?(R?[DC])([A-Z])?(\d+(?:,\d+)?)(.*)$/i
      );

      if (!match) {
        throw new Error(`MT940 transaction line ${transactions.length + 1} has an unsupported or invalid :61: format.`);
      }

      const [, dateText, indicator, , rawAmount, details] = match;
      const numericAmount = rawAmount.replace(',', '.');
      const isDebit = indicator.toUpperCase().endsWith('D');
      const amountText = isDebit ? `-${numericAmount}` : numericAmount;
      const cents = parseAmount(amountText);
      const referenceMatch = details.match(/\/\/\s*([A-Za-z0-9./_-]+)/);

      current = {
        reference: referenceMatch?.[1] ?? '',
        date: normalizeMt940Date(dateText),
        amountText,
        amountStatus: cents === null ? 'invalid' : 'valid',
        cents,
        description: '',
        transactionType: details.match(/N([A-Z]{3,4})/i)?.[1] ?? '',
        sourceIndex: transactions.length + 1,
      };
      continue;
    }

    if (line.startsWith(':86:')) {
      if (current) {
        inDescription = true;
        const description = line.slice(4).trim();
        if (description) descriptionLines.push(description);
      }
      continue;
    }

    if (line.startsWith(':')) {
      inDescription = false;
      continue;
    }

    if (current && inDescription) {
      descriptionLines.push(line);
    }
  }

  saveCurrent();

  if (!transactions.length) {
    throw new Error('No MT940 transactions were found. Check that the file contains :61: transaction records.');
  }

  return transactions;
}


function normalizeBai2Date(value: string): string {
  const match = value.match(/^(\d{2})(\d{2})(\d{2})$/);
  if (!match) return '';
  const year = Number(match[1]);
  const fullYear = year >= 50 ? 1900 + year : 2000 + year;
  return `${fullYear}-${match[2]}-${match[3]}`;
}

export function parseBai2Transactions(text: string): BankTransaction[] {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const records = source.split('/').map(record => record.trim()).filter(Boolean);

  let groupDate = '';
  let groupCurrency = '';
  let accountCurrency = '';
  let currentTransaction: BankTransaction | null = null;
  const transactions: BankTransaction[] = [];

  const saveCurrent = () => {
    if (currentTransaction) {
      transactions.push(currentTransaction);
      currentTransaction = null;
    }
  };

  for (const record of records) {
    const fields = record.split(',').map(field => field.trim());
    const recordType = fields[0];

    if (recordType === '02') {
      saveCurrent();
      groupDate = normalizeBai2Date(fields[4] ?? '');
      groupCurrency = fields[6] ?? '';
      continue;
    }

    if (recordType === '03') {
      saveCurrent();
      accountCurrency = fields[2] || groupCurrency;
      continue;
    }

    if (recordType === '16') {
      saveCurrent();

      const typeCode = Number(fields[1]);
      const rawAmount = fields[2] ?? '';
      const currency = accountCurrency || groupCurrency;

      if (!groupDate || !/^\d{6}$/.test(fields[4] ?? '')) {
        if (!groupDate) throw new Error('BAI2 transaction is missing a valid group date.');
      }

      if (!/^[A-Z]{3}$/.test(currency)) {
        throw new Error('BAI2 transaction is missing a valid currency code.');
      }

      if (/^(BIF|CLP|DJF|GNF|ISK|JPY|KMF|KRW|PYG|RWF|UGX|VND|VUV|XAF|XOF|XPF|BHD|IQD|JOD|KWD|LYD|OMR|TND)$/i.test(currency)) {
        throw new Error(`BAI2 currency ${currency} uses a decimal precision this parser does not yet support.`);
      }

      if (!Number.isInteger(typeCode) || !/^\d+$/.test(rawAmount)) {
        throw new Error(`BAI2 transaction ${transactions.length + 1} has an invalid type code or amount.`);
      }
      const isCredit = (typeCode >= 101 && typeCode <= 399) || (typeCode >= 920 && typeCode <= 959);
      const isDebit = (typeCode >= 401 && typeCode <= 699) || (typeCode >= 960 && typeCode <= 999);

      if (!isCredit && !isDebit) {
        throw new Error(`BAI2 transaction type code ${typeCode} is not supported for debit/credit classification.`);
      }

      const fundsType = fields[3] ?? '';
      if (fundsType && !/^[0-7]$/.test(fundsType)) {
        throw new Error(`BAI2 funds type "${fundsType}" is not supported by this parser yet.`);
      }

      const amountValue = Number(rawAmount) / 100;
      const amountText = `${isDebit ? '-' : ''}${amountValue.toFixed(2)}`;
      const cents = parseAmount(amountText);

      currentTransaction = {
        reference: fields[4] || fields[5] || '',
        date: groupDate,
        amountText,
        amountStatus: cents === null ? 'invalid' : 'valid',
        cents,
        description: fields.slice(6).join(',').trim(),
        transactionType: String(typeCode),
        sourceIndex: transactions.length + 1,
      };
      continue;
    }

    if (recordType === '88' && currentTransaction) {
      const continuation = fields.slice(1).join(',').trim();
      if (continuation) {
        currentTransaction.description = [currentTransaction.description, continuation]
          .filter(Boolean).join(' \u2014 ').trim();
      }
    }
  }

  saveCurrent();

  if (!transactions.length) {
    throw new Error('No BAI2 transactions were found. Check that the file contains 02 group headers and 16 transaction detail records.');
  }

  return transactions;
}
export function parseBankTransactions(
  text: string,
  format: BankFileFormat
): BankTransaction[] {
  switch (format) {
    case 'ofx':
    case 'qbo':
    case 'qfx':
      return parseOfxTransactions(text);

    case 'mt940':
      return parseMt940Transactions(text);

    case 'bai2':
      return parseBai2Transactions(text);
  }
}
