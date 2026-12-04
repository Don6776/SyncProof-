export type Side = 'A' | 'B';
export type AmountStatus = 'valid' | 'blank' | 'invalid';

export type SourceFile = {
  id: string;
  fileName: string;
  format: 'csv' | 'xlsx' | 'xls' | 'pdf' | 'ofx' | 'qbo' | 'qfx' | 'mt940' | 'bai2';
  recordCount: number;
};

export type RecordRow = {
  number: string;
  key: string;
  customer: string;
  date: string;
  amountText: string;
  amountStatus: AmountStatus;
  cents: number | null;
  issues: string[];
  sourceIndex: number;
  sourceId?: string;
  sourceFileName?: string;
};
export type UploadData = {
  id?: string;
  fileName: string;
  rows: RecordRow[];
  count: number;
  format?: SourceFile['format'];
};

export type MultiFileUpload = {
  files: SourceFile[];
  rows: RecordRow[];
  totalRecords: number;
};

export type ResultType =
  | 'Matched'
  | 'Amount differs'
  | 'Customer name differs'
  | 'Only in A'
  | 'Only in B'
  | 'Needs review';

export type IssueCategory =
  | 'matched'
  | 'amount-difference'
  | 'customer-name-difference'
  | 'missing'
  | 'duplicate'
  | 'review';

export type ComparisonStatus =
  | 'Match'
  | 'Difference detected'
  | 'Not compared'
  | 'Duplicate'
  | 'Not found';

export type ComparisonChecks = {
  invoiceNumber: ComparisonStatus;
  amount: ComparisonStatus;
  customerName: ComparisonStatus;
};

export type ResultRow = {
  id: string;
  issueId: string;
  category: IssueCategory;
  number: string;
  customer: string;
  dateA: string;
  dateB: string;
  a: RecordRow | null;
  b: RecordRow | null;
  type: ResultType;
  comparison: ComparisonChecks;
  customerNameDifferent: boolean;
  additionalCategories: IssueCategory[];
  explanation: string;
  sourceRecords?: Array<{ sourceId: string; sourceFileName: string; record: RecordRow }>;
};

export const CUSTOMER_NAME_DIFFERENCE_EXPLANATION =
  'The invoice number and amount agree, but the customer names differ. Verify that both records belong to the same customer.';

function formatMoney(cents: number | null): string {
  if (cents === null) return '-';
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
}

export function parseAmount(raw: string): number | null {
  let value = raw.trim();
  if (!value) return null;
  const parenthesized = /^\(.*\)$/.test(value);
  if (parenthesized) value = value.slice(1, -1).trim();
  const negative = parenthesized || value.startsWith('-');
  if (value.startsWith('-')) value = value.slice(1);
  value = value.replace(/^\$\s*/, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value)) return null;
  value = value.replace(/,/g, '');
  const [whole, decimal = ''] = value.split('.');
  const cents = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? (negative ? -cents : cents) : null;
}

function normalizeCustomerName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

function recordIssueDetails(record: RecordRow, side: Side): string {
  const details: string[] = [];
  if (record.amountStatus === 'blank') {
    details.push(`File ${side}, row ${record.sourceIndex}: total_amount is blank. Correct or verify the source data before relying on this comparison.`);
  } else if (record.amountStatus === 'invalid' || record.cents === null) {
    details.push(`File ${side}, row ${record.sourceIndex}: total_amount contains the invalid original value "${record.amountText}". Correct or verify the source data before relying on this comparison.`);
  }
  const otherIssues = record.issues.filter((issue) => !issue.startsWith('The total_amount value'));
  otherIssues.forEach((issue) => details.push(`File ${side}, row ${record.sourceIndex}: ${issue}`));
  return details.join(' ');
}

function comparisonSummary(comparison: ComparisonChecks): string {
  return `Invoice number: ${comparison.invoiceNumber}. Amount: ${comparison.amount}. Customer name: ${comparison.customerName}.`;
}

export function compareRows(fileA: UploadData, fileB: UploadData): ResultRow[] {
  const results: ResultRow[] = [];
  const groups = (rows: RecordRow[]) => {
    const map = new Map<string, RecordRow[]>();
    rows.forEach((record) => {
      if (!record.key) return;
      map.set(record.key, [...(map.get(record.key) ?? []), record]);
    });
    return map;
  };
  const aGroups = groups(fileA.rows);
  const bGroups = groups(fileB.rows);
  let serial = 0;
  const push = (
    a: RecordRow | null,
    b: RecordRow | null,
    type: ResultType,
    category: IssueCategory,
    issueId: string,
    explanation: string,
    number = a?.number || b?.number || '',
    additionalCategories: IssueCategory[] = [],
  ) => {
    const hasPair = Boolean(a && b);
    const customerNameDifferent = Boolean(
      a?.customer.trim() && b?.customer.trim() &&
      normalizeCustomerName(a.customer) !== normalizeCustomerName(b.customer),
    );
    const comparison: ComparisonChecks = {
      invoiceNumber: hasPair ? 'Match' : category === 'duplicate' ? 'Duplicate' : category === 'missing' ? 'Not found' : 'Not compared',
      amount: a?.cents !== null && a?.cents !== undefined && b?.cents !== null && b?.cents !== undefined
        ? (a.cents === b.cents ? 'Match' : 'Difference detected')
        : 'Not compared',
      customerName: hasPair && a?.customer.trim() && b?.customer.trim()
        ? (customerNameDifferent ? 'Difference detected' : 'Match')
        : 'Not compared',
    };
    const customer = customerNameDifferent
      ? `File A: ${a?.customer} | File B: ${b?.customer}`
      : a?.customer || b?.customer || 'Customer not provided';
    results.push({
      id: `result-${serial++}`,
      issueId,
      category,
      number,
      customer,
      dateA: a?.date ?? '',
      dateB: b?.date ?? '',
      a,
      b,
      type,
      comparison,
      customerNameDifferent,
      additionalCategories,
      explanation: `${comparisonSummary(comparison)} ${explanation}`,
    });
  };
  const keys = new Set([...aGroups.keys(), ...bGroups.keys()]);
  for (const key of keys) {
    const as = aGroups.get(key) ?? [];
    const bs = bGroups.get(key) ?? [];
    const issueId = `invoice:${key}`;
    if (as.length > 1 || bs.length > 1) {
      const all = [...as.map((record) => ({ side: 'A' as const, record })), ...bs.map((record) => ({ side: 'B' as const, record }))];
      const explanation = `File A contains ${as.length} record${as.length === 1 ? '' : 's'} with invoice number ${as[0]?.number || bs[0]?.number}, while File B contains ${bs.length}. These records were not matched automatically. A person should review the source records to determine whether the duplication is legitimate. File A source rows: ${as.length ? as.map((record) => record.sourceIndex).join(', ') : 'none'}; File B source rows: ${bs.length ? bs.map((record) => record.sourceIndex).join(', ') : 'none'}.`;
      all.forEach(({ side, record }) => {
        const sourceDetails = recordIssueDetails(record, side);
        const additionalCategories: IssueCategory[] = record.issues.length || record.amountStatus !== 'valid' ? ['review'] : [];
        push(
          side === 'A' ? record : null, side === 'B' ? record : null, 'Needs review', 'duplicate', issueId,
          `${explanation} This affected source row is File ${side}, row ${record.sourceIndex}.${sourceDetails ? ` ${sourceDetails}` : ''}`,
          undefined,
          additionalCategories,
        );
      });
      continue;
    }
    if (as.length === 1 && bs.length === 1) {
      const a = as[0];
      const b = bs[0];
      const customerNameDifferent = Boolean(
        a.customer.trim() && b.customer.trim() &&
        normalizeCustomerName(a.customer) !== normalizeCustomerName(b.customer),
      );
      const customerDifference = a.cents !== null && a.cents === b.cents
        ? CUSTOMER_NAME_DIFFERENCE_EXPLANATION
        : 'The customer names differ. Verify that both records belong to the same customer.';
      if (a.issues.length || b.issues.length) {
        const details = [recordIssueDetails(a, 'A'), recordIssueDetails(b, 'B')].filter(Boolean).join(' ');
        const nameDetails = customerNameDifferent ? ` ${customerDifference} File A customer: ${a.customer}. File B customer: ${b.customer}.` : '';
        push(a, b, 'Needs review', 'review', issueId, `This invoice number is present in both files, but at least one record cannot be compared reliably. File A row ${a.sourceIndex}; File B row ${b.sourceIndex}. ${details}${nameDetails}`);
      } else if (a.cents === b.cents && customerNameDifferent) {
        push(a, b, 'Customer name differs', 'customer-name-difference', issueId, `${customerDifference} File A customer: ${a.customer}. File B customer: ${b.customer}.`);
      } else if (a.cents === b.cents) {
        push(a, b, 'Matched', 'matched', issueId, 'All compared fields agree. Invoice dates are shown as context only and were not compared.');
      } else {
        const amountExplanation = `The amounts differ by ${formatMoney(Math.abs((a.cents ?? 0) - (b.cents ?? 0)))}. File A row ${a.sourceIndex}; File B row ${b.sourceIndex}. A person should review the source records; this difference alone does not establish an error or loss.`;
        const nameDetails = customerNameDifferent ? ` ${customerDifference} File A customer: ${a.customer}. File B customer: ${b.customer}.` : '';
        push(a, b, 'Amount differs', 'amount-difference', issueId, `${amountExplanation}${nameDetails}`);
      }
    } else {
      const record = as[0] ?? bs[0];
      if (!record) continue;
      const side: Side = as.length ? 'A' : 'B';
      const absentFrom: Side = side === 'A' ? 'B' : 'A';
      if (record.amountStatus !== 'valid' || record.cents === null) {
        const sourceDetails = recordIssueDetails(record, side);
        push(
          side === 'A' ? record : null,
          side === 'B' ? record : null,
          'Needs review',
          'review',
          issueId,
          `${sourceDetails} Invoice ${record.number} is not present in File ${absentFrom}. Because its amount is invalid or blank, Reconciliation flags it for review rather than treating it as an ordinary missing invoice.`,
        );
        continue;
      }
      const otherIssues = record.issues.length ? ` Also review this record: ${record.issues.join(' ')}` : '';
      if (as.length) push(record, null, 'Only in A', 'missing', issueId, `No unique invoice with this number was found in File B. File A row ${record.sourceIndex}. Check the export scope and source record.${otherIssues}`);
      else push(null, record, 'Only in B', 'missing', issueId, `No unique invoice with this number was found in File A. File B row ${record.sourceIndex}. Check the export scope and source record.${otherIssues}`);
    }
  }
  fileA.rows.filter((record) => !record.key).forEach((record) => push(record, null, 'Needs review', 'review', `row:A:${record.sourceIndex}`, record.issues.join(' ') || 'Invoice number is missing, so this record cannot be matched reliably.'));
  fileB.rows.filter((record) => !record.key).forEach((record) => push(null, record, 'Needs review', 'review', `row:B:${record.sourceIndex}`, record.issues.join(' ') || 'Invoice number is missing, so this record cannot be matched reliably.'));
  return results;
}


export function compareMultipleFiles(files: UploadData[]): ResultRow[] {
  if (files.length < 2) return [];

  type MultiSourceRecord = {
    sourceId: string;
    sourceFileName: string;
    record: RecordRow;
  };

  const grouped = new Map<string, MultiSourceRecord[]>();
  const unkeyed: MultiSourceRecord[] = [];

  files.forEach((file, fileIndex) => {
    const sourceId = file.id || `file-${fileIndex + 1}`;

    file.rows.forEach((record) => {
      const sourceRecord: MultiSourceRecord = {
        sourceId,
        sourceFileName: file.fileName,
        record: {
          ...record,
          sourceId,
          sourceFileName: file.fileName,
        },
      };

      if (!record.key.trim()) {
        unkeyed.push(sourceRecord);
        return;
      }

      const existing = grouped.get(record.key) ?? [];
      existing.push(sourceRecord);
      grouped.set(record.key, existing);
    });
  });

  const results: ResultRow[] = [];
  let serial = 0;

  const addResult = (
    records: MultiSourceRecord[],
    category: IssueCategory,
    type: ResultType,
    explanation: string,
    issueId: string,
  ) => {
    const sourceRecords = records.map((item) => ({
      sourceId: item.sourceId,
      sourceFileName: item.sourceFileName,
      record: item.record,
    }));

    const first = records[0]?.record ?? null;
    const second = records[1]?.record ?? null;
    const validAmounts = records
      .map((item) => item.record)
      .filter((record) => record.amountStatus === 'valid' && record.cents !== null)
      .map((record) => record.cents as number);

    const amountComparable = validAmounts.length === records.length && records.length > 0;
    const amountsAgree = amountComparable && validAmounts.every((amount) => amount === validAmounts[0]);

    const customerNames = records
      .map((item) => normalizeCustomerName(item.record.customer))
      .filter(Boolean);
    const customerNameDifferent = category !== 'duplicate' && new Set(customerNames).size > 1;

    const comparison: ComparisonChecks = {
      invoiceNumber: category === 'duplicate'
        ? 'Duplicate'
        : category === 'missing'
          ? 'Not found'
          : 'Match',
      amount: amountComparable
        ? (amountsAgree ? 'Match' : 'Difference detected')
        : 'Not compared',
      customerName: category === 'duplicate'
        ? 'Not compared'
        : customerNames.length === records.length && records.length > 0
          ? (customerNameDifferent ? 'Difference detected' : 'Match')
          : 'Not compared',
    };

    results.push({
      id: `multi-result-${serial++}`,
      issueId,
      category,
      number: first?.number || 'Invoice number unavailable',
      customer: customerNameDifferent
        ? records.map((item) => `${item.sourceFileName}: ${item.record.customer || 'Not provided'}`).join(' | ')
        : first?.customer || 'Customer not provided',
      dateA: first?.date ?? '',
      dateB: second?.date ?? '',
      a: first,
      b: second,
      type,
      comparison,
      customerNameDifferent,
      additionalCategories: [],
      explanation: `${comparisonSummary(comparison)} ${explanation}`,
      sourceRecords,
    });
  };

  for (const [key, records] of grouped) {
    const issueId = `invoice:${key}`;
    const recordsBySource = new Map<string, MultiSourceRecord[]>();

    records.forEach((item) => {
      const existing = recordsBySource.get(item.sourceId) ?? [];
      existing.push(item);
      recordsBySource.set(item.sourceId, existing);
    });

    const hasDuplicate = Array.from(recordsBySource.values()).some((items) => items.length > 1);
    const missingSources = files
      .map((file, index) => file.id || `file-${index + 1}`)
      .filter((sourceId) => !recordsBySource.has(sourceId));

    if (hasDuplicate) {
      const duplicateDetails = Array.from(recordsBySource.entries())
        .filter(([, items]) => items.length > 1)
        .map(([sourceId, items]) => {
          const sourceName = items[0].sourceFileName;
          const rows = items.map((item) => item.record.sourceIndex).join(', ');
          return `${sourceName} contains ${items.length} records at rows ${rows}`;
        })
        .join('; ');

      addResult(
        records,
        'duplicate',
        'Needs review',
        `Duplicate invoice records were found. ${duplicateDetails}. Review these source records before relying on the comparison.`,
        issueId,
      );
      continue;
    }

    const hasInvalidData = records.some((item) =>
      item.record.amountStatus !== 'valid' ||
      item.record.cents === null ||
      item.record.issues.length > 0
    );

    if (hasInvalidData) {
      const details = records
        .filter((item) =>
          item.record.amountStatus !== 'valid' ||
          item.record.cents === null ||
          item.record.issues.length > 0
        )
        .map((item) => {
          const row = item.record;
          const issues = [
            row.amountStatus === 'blank' ? 'amount is blank' : '',
            row.amountStatus === 'invalid' || row.cents === null ? `amount is invalid (${row.amountText})` : '',
            ...row.issues,
          ].filter(Boolean);
          return `${item.sourceFileName}, row ${row.sourceIndex}: ${issues.join('; ')}`;
        })
        .join('. ');

      addResult(
        records,
        'review',
        'Needs review',
        `At least one source record contains data that needs review. ${details}`,
        issueId,
      );
      continue;
    }

    if (missingSources.length > 0) {
      const missingNames = files
        .filter((file, index) => missingSources.includes(file.id || `file-${index + 1}`))
        .map((file) => file.fileName);

      addResult(
        records,
        'missing',
        'Needs review',
        `Invoice ${records[0].record.number} was not found in: ${missingNames.join(', ')}. Check the export scope and source records.`,
        issueId,
      );
      continue;
    }

    const amounts = records.map((item) => item.record.cents);
    if (!amounts.every((amount) => amount === amounts[0])) {
      addResult(
        records,
        'amount-difference',
        'Amount differs',
        `The amounts do not agree across all ${records.length} files. Review the source records to determine the reason.`,
        issueId,
      );
      continue;
    }

    const names = records.map((item) => normalizeCustomerName(item.record.customer));
    if (new Set(names).size > 1) {
      addResult(
        records,
        'customer-name-difference',
        'Customer name differs',
        'The invoice number and amount agree, but customer names differ across the uploaded files. Verify that the records belong to the same customer.',
        issueId,
      );
      continue;
    }

    addResult(
      records,
      'matched',
      'Matched',
      `This invoice appears once in each of the ${files.length} uploaded files, and the compared amounts and customer names agree. Dates are shown as context only and were not compared.`,
      issueId,
    );
  }

  unkeyed.forEach((item) => {
    addResult(
      [item],
      'review',
      'Needs review',
      `${item.sourceFileName}, row ${item.record.sourceIndex}: invoice number is missing, so this record cannot be matched reliably.`,
      `row:${item.sourceId}:${item.record.sourceIndex}`,
    );
  });

  return results;
}
export type BankUploadData = {
  id?: string;
  fileName: string;
  rows: import('./bank-parser.ts').BankTransaction[];
  count: number;
  format: 'ofx' | 'qbo' | 'qfx' | 'mt940' | 'bai2';
};

export type BankResultCategory =
  | 'matched'
  | 'amount-difference'
  | 'date-difference'
  | 'missing'
  | 'duplicate'
  | 'review';

export type BankResultRow = {
  id: string;
  reference: string;
  category: BankResultCategory;
  transactionA: import('./bank-parser.ts').BankTransaction | null;
  transactionB: import('./bank-parser.ts').BankTransaction | null;
  sources?: Array<{
    fileName: string;
    transaction: import('./bank-parser.ts').BankTransaction | null;
  }>;
  explanation: string;
};

export function compareBankTransactions(
  fileA: BankUploadData,
  fileB: BankUploadData
): BankResultRow[] {
  const results: BankResultRow[] = [];
  const groupByReference = (rows: BankUploadData['rows']) => {
    const groups = new Map<string, typeof rows>();
    rows.forEach((row) => {
      const reference = row.reference.trim().toLowerCase();
      if (!reference) return;
      groups.set(reference, [...(groups.get(reference) ?? []), row]);
    });
    return groups;
  };

  const aGroups = groupByReference(fileA.rows);
  const bGroups = groupByReference(fileB.rows);
  const references = new Set([...aGroups.keys(), ...bGroups.keys()]);

  const addResult = (
    reference: string,
    category: BankResultCategory,
    transactionA: BankResultRow['transactionA'],
    transactionB: BankResultRow['transactionB'],
    explanation: string,
  ) => {
    results.push({
      id: `bank-${results.length + 1}-${reference || 'unreferenced'}`,
      reference,
      category,
      transactionA,
      transactionB,
      explanation,
    });
  };

  for (const reference of references) {
    const aRows = aGroups.get(reference) ?? [];
    const bRows = bGroups.get(reference) ?? [];

    if (aRows.length > 1 || bRows.length > 1) {
      addResult(
        reference,
        'duplicate',
        aRows[0] ?? null,
        bRows[0] ?? null,
        `Reference ${reference} appears more than once in at least one uploaded file. Review the duplicate records.`,
      );
      continue;
    }

    const a = aRows[0] ?? null;
    const b = bRows[0] ?? null;

    if (!a || !b) {
      addResult(
        reference,
        'missing',
        a,
        b,
        `Transaction ${reference} appears in only one uploaded file.`,
      );
      continue;
    }

    if (a.amountStatus !== 'valid' || b.amountStatus !== 'valid') {
      addResult(
        reference,
        'review',
        a,
        b,
        `Transaction ${reference} has a blank or invalid amount in at least one file.`,
      );
      continue;
    }

    if (a.cents !== b.cents) {
      addResult(
        reference,
        'amount-difference',
        a,
        b,
        `Transaction ${reference} has different amounts in the two files.`,
      );
      continue;
    }

    if (a.date !== b.date) {
      addResult(
        reference,
        'date-difference',
        a,
        b,
        `Transaction ${reference} has different dates in the two files.`,
      );
      continue;
    }

    addResult(
      reference,
      'matched',
      a,
      b,
      `Transaction ${reference} has matching amounts and dates.`,
    );
  }

  fileA.rows.forEach((row) => {
    if (!row.reference.trim()) {
      addResult(
        '',
        'review',
        row,
        null,
        `File A, row ${row.sourceIndex}: transaction has no reliable reference and needs human review.`,
      );
    }
  });

  fileB.rows.forEach((row) => {
    if (!row.reference.trim()) {
      addResult(
        '',
        'review',
        null,
        row,
        `File B, row ${row.sourceIndex}: transaction has no reliable reference and needs human review.`,
      );
    }
  });

  return results;
}
// Multi-file bank comparison. The original two-file function remains available
// for backward compatibility with existing callers and tests.
export function compareMultipleBankFiles(files: BankUploadData[]): BankResultRow[] {
  if (files.length < 2) return [];

  const results: BankResultRow[] = [];
  const groupsByFile = files.map((file) => {
    const groups = new Map<string, typeof file.rows>();
    file.rows.forEach((row) => {
      const reference = row.reference.trim().toLowerCase();
      if (!reference) return;
      groups.set(reference, [...(groups.get(reference) ?? []), row]);
    });
    return groups;
  });

  const references = new Set<string>();
  groupsByFile.forEach((groups) => groups.forEach((_rows, reference) => references.add(reference)));

  const addResult = (
    reference: string,
    category: BankResultCategory,
    transactions: Array<import('./bank-parser.ts').BankTransaction | null>,
    explanation: string,
  ) => {
    results.push({
      id: `bank-multi-${results.length + 1}-${reference || 'unreferenced'}`,
      reference,
      category,
      transactionA: transactions[0] ?? null,
      transactionB: transactions[1] ?? null,
      sources: files.map((file, index) => ({
        fileName: file.fileName,
        transaction: transactions[index] ?? null,
      })),
      explanation,
    });
  };

  for (const reference of references) {
    const groups = groupsByFile.map((fileGroups) => fileGroups.get(reference) ?? []);
    const transactions = groups.map((rows) => rows[0] ?? null);

    if (groups.some((rows) => rows.length > 1)) {
      addResult(reference, 'duplicate', transactions,
        `Reference ${reference} appears more than once in at least one uploaded file. Review the duplicate records.`);
      continue;
    }

    if (transactions.some((transaction) => transaction === null)) {
      const presentIn = files.filter((_file, index) => transactions[index] !== null).map((file) => file.fileName);
      const missingFrom = files.filter((_file, index) => transactions[index] === null).map((file) => file.fileName);
      addResult(reference, 'missing', transactions,
        `Transaction ${reference} appears in ${presentIn.join(', ')} and is missing from ${missingFrom.join(', ')}.`);
      continue;
    }

    const present = transactions.filter((transaction): transaction is NonNullable<typeof transaction> => transaction !== null);

    if (present.some((transaction) => transaction.amountStatus !== 'valid')) {
      addResult(reference, 'review', transactions,
        `Transaction ${reference} has a blank or invalid amount in at least one uploaded file.`);
      continue;
    }

    if (present.some((transaction) => transaction.cents !== present[0].cents)) {
      addResult(reference, 'amount-difference', transactions,
        `Transaction ${reference} has different amounts across the uploaded files.`);
      continue;
    }

    if (present.some((transaction) => transaction.date !== present[0].date)) {
      addResult(reference, 'date-difference', transactions,
        `Transaction ${reference} has different dates across the uploaded files.`);
      continue;
    }

    addResult(reference, 'matched', transactions,
      `Transaction ${reference} has matching amounts and dates across all ${files.length} uploaded files.`);
  }

  files.forEach((file, fileIndex) => {
    file.rows.forEach((row) => {
      if (!row.reference.trim()) {
        const transactions = files.map((_item, index) => index === fileIndex ? row : null);
        addResult('', 'review', transactions,
          `${file.fileName}, row ${row.sourceIndex}: transaction has no reliable reference and needs human review.`);
      }
    });
  });

  return results;
}
