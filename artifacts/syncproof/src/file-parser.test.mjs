import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { parseUploadedFile, parseUploadedBankFile } from './file-parser.ts';

const headers = [
  'invoice_number',
  'customer_name',
  'invoice_date',
  'total_amount',
];

const dataRows = [
  headers,
  ['INV-TEST-1', 'Alpha Supplies', '2026-11-01', '1250.00'],
];

function makeExcelFile(extension) {
  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet(dataRows);
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Invoices');

  const bytes = XLSX.write(workbook, {
    bookType: extension === 'xls' ? 'biff8' : 'xlsx',
    type: 'array',
  });

  const buffer = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

  return {
    name: `test.${extension}`,
    async text() {
      throw new Error('Excel files should not be read as text.');
    },
    async arrayBuffer() {
      return buffer;
    },
  };
}

function makeCsvFile(name, content) {
  return {
    name,
    async text() {
      return content;
    },
    async arrayBuffer() {
      throw new Error('CSV files should not be read as an array buffer.');
    },
  };
}

test('parses CSV records and converts amounts to cents', async () => {
  const csv = [
    headers.join(','),
    'INV-TEST-1,Alpha Supplies,2026-11-01,1250.00',
  ].join('\n');

  const result = await parseUploadedFile(makeCsvFile('test.csv', csv));

  assert.equal(result.format, 'csv');
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].number, 'INV-TEST-1');
  assert.equal(result.rows[0].customer, 'Alpha Supplies');
  assert.equal(result.rows[0].cents, 125000);
  assert.equal(result.rows[0].amountStatus, 'valid');
  assert.equal(result.rows[0].sourceIndex, 2);
});

test('preserves commas inside quoted CSV customer names', async () => {
  const csv = [
    headers.join(','),
    'INV-TEST-2,"Morrow, Hale & Co.",2026-11-01,500.00',
  ].join('\n');

  const result = await parseUploadedFile(makeCsvFile('quoted.csv', csv));

  assert.equal(result.rows[0].customer, 'Morrow, Hale & Co.');
});

test('parses XLSX workbooks', async () => {
  const result = await parseUploadedFile(makeExcelFile('xlsx'));

  assert.equal(result.format, 'xlsx');
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].number, 'INV-TEST-1');
  assert.equal(result.rows[0].cents, 125000);
});

test('parses XLS workbooks', async () => {
  const result = await parseUploadedFile(makeExcelFile('xls'));

  assert.equal(result.format, 'xls');
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].number, 'INV-TEST-1');
  assert.equal(result.rows[0].cents, 125000);
});

test('rejects CSV files with missing required headers', async () => {
  const csv = [
    'invoice_number,customer_name,invoice_date',
    'INV-TEST-1,Alpha Supplies,2026-11-01',
  ].join('\n');

  await assert.rejects(
    parseUploadedFile(makeCsvFile('missing-header.csv', csv)),
    /Missing required column: total_amount/
  );
});

test('rejects empty CSV files', async () => {
  await assert.rejects(
    parseUploadedFile(makeCsvFile('empty.csv', '')),
    /file is empty/i
  );
});

test('rejects unsupported file extensions', async () => {
  await assert.rejects(
    parseUploadedFile(makeCsvFile('test.txt', 'some text')),
    /Supported formats/
  );
});

function escapePdfText(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function makePdfFile(name, pdfHeaders = headers, pdfRows = [dataRows[1]]) {
  const xPositions = [40, 230, 470, 690];
  const lines = [pdfHeaders, ...pdfRows];
  const content = lines.map((cells, rowIndex) => {
    const y = 700 - rowIndex * 25;
    return cells.map((cell, index) =>
      `BT /F1 10 Tf 1 0 0 1 ${xPositions[index]} ${y} Tm (${escapePdfText(cell)}) Tj ET`
    ).join('\n');
  }).join('\n');

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 900 780] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];

  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(new TextEncoder().encode(pdf).length);
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }

  const xrefOffset = new TextEncoder().encode(pdf).length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  const bytes = new TextEncoder().encode(pdf);

  return {
    name,
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    async text() {
      throw new Error('PDF files should not be read as text.');
    },
  };
}

test('parses text-based PDF invoice records', async () => {
  const result = await parseUploadedFile(makePdfFile('invoices.pdf'));

  assert.equal(result.format, 'pdf');
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].number, 'INV-TEST-1');
  assert.equal(result.rows[0].customer, 'Alpha Supplies');
  assert.equal(result.rows[0].date, '2026-11-01');
  assert.equal(result.rows[0].cents, 125000);
  assert.equal(result.rows[0].sourceIndex, 2);
});

test('rejects PDFs without the required invoice table headers', async () => {
  const incompleteHeaders = [
    'invoice_number',
    'customer_name',
    'invoice_date',
  ];

  await assert.rejects(
    parseUploadedFile(makePdfFile('incomplete.pdf', incompleteHeaders, [
      ['INV-TEST-1', 'Alpha Supplies', '2026-11-01'],
    ])),
    /No recognizable invoice table was found/
  );
});

test('parses XML-style OFX bank transactions', async () => {
  const { parseOfxTransactions } = await import('./bank-parser.ts');
  const ofx = `
    <OFX>
      <BANKTRANLIST>
        <STMTTRN>
          <TRNTYPE>DEBIT</TRNTYPE>
          <DTPOSTED>20261201090000</DTPOSTED>
          <TRNAMT>-125.50</TRNAMT>
          <FITID>TXN-001</FITID>
          <NAME>Office Supplies</NAME>
          <MEMO>Monthly purchase</MEMO>
        </STMTTRN>
      </BANKTRANLIST>
    </OFX>
  `;

  const rows = parseOfxTransactions(ofx);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].reference, 'TXN-001');
  assert.equal(rows[0].date, '2026-12-01');
  assert.equal(rows[0].cents, -12550);
  assert.equal(rows[0].description, 'Office Supplies — Monthly purchase');
  assert.equal(rows[0].transactionType, 'DEBIT');
});

test('parses SGML-style OFX transactions without closing tags', async () => {
  const { parseOfxTransactions } = await import('./bank-parser.ts');
  const ofx = `
    OFXHEADER:100
    DATA:OFXSGML
    <OFX>
    <BANKTRANLIST>
    <STMTTRN>
    <TRNTYPE>CREDIT
    <DTPOSTED>20261202120000
    <TRNAMT>450.00
    <FITID>TXN-002
    <NAME>Customer payment
    <STMTTRN>
    <TRNTYPE>DEBIT
    <DTPOSTED>20261203120000
    <TRNAMT>-25.00
    <FITID>TXN-003
    <NAME>Bank fee
    <LEDGERBAL>
  `;

  const rows = parseOfxTransactions(ofx);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].reference, 'TXN-002');
  assert.equal(rows[0].cents, 45000);
  assert.equal(rows[1].reference, 'TXN-003');
  assert.equal(rows[1].cents, -2500);
});

test('matches bank transactions with the same reference, amount and date', async () => {
  const { compareBankTransactions } = await import('./comparison.ts');

  const makeTransaction = (overrides = {}) => ({
    reference: 'TXN-100',
    date: '2026-12-01',
    amountText: '125.50',
    amountStatus: 'valid',
    cents: 12550,
    description: 'Office supplies',
    transactionType: 'DEBIT',
    sourceIndex: 1,
    ...overrides,
  });

  const fileA = {
    fileName: 'bank-a.ofx',
    rows: [makeTransaction()],
    count: 1,
    format: 'ofx',
  };

  const fileB = {
    fileName: 'bank-b.qbo',
    rows: [makeTransaction()],
    count: 1,
    format: 'qbo',
  };

  const results = compareBankTransactions(fileA, fileB);

  assert.equal(results.length, 1);
  assert.equal(results[0].category, 'matched');
});

test('flags bank transaction amount differences', async () => {
  const { compareBankTransactions } = await import('./comparison.ts');

  const base = {
    reference: 'TXN-101',
    date: '2026-12-01',
    amountText: '125.50',
    amountStatus: 'valid',
    cents: 12550,
    description: 'Office supplies',
    transactionType: 'DEBIT',
    sourceIndex: 1,
  };

  const results = compareBankTransactions(
    { fileName: 'a.ofx', rows: [base], count: 1, format: 'ofx' },
    { fileName: 'b.qbo', rows: [{ ...base, cents: 15000 }], count: 1, format: 'qbo' }
  );

  assert.equal(results[0].category, 'amount-difference');
});

test('flags bank transaction date differences', async () => {
  const { compareBankTransactions } = await import('./comparison.ts');

  const base = {
    reference: 'TXN-102',
    date: '2026-12-01',
    amountText: '125.50',
    amountStatus: 'valid',
    cents: 12550,
    description: 'Office supplies',
    transactionType: 'DEBIT',
    sourceIndex: 1,
  };

  const results = compareBankTransactions(
    { fileName: 'a.ofx', rows: [base], count: 1, format: 'ofx' },
    { fileName: 'b.qbo', rows: [{ ...base, date: '2026-12-02' }], count: 1, format: 'qbo' }
  );

  assert.equal(results[0].category, 'date-difference');
});

test('flags bank transactions missing from one file', async () => {
  const { compareBankTransactions } = await import('./comparison.ts');

  const transaction = {
    reference: 'TXN-103',
    date: '2026-12-01',
    amountText: '125.50',
    amountStatus: 'valid',
    cents: 12550,
    description: 'Office supplies',
    transactionType: 'DEBIT',
    sourceIndex: 1,
  };

  const results = compareBankTransactions(
    { fileName: 'a.ofx', rows: [transaction], count: 1, format: 'ofx' },
    { fileName: 'b.qbo', rows: [], count: 0, format: 'qbo' }
  );

  assert.equal(results[0].category, 'missing');
});

test('flags duplicate bank transaction references', async () => {
  const { compareBankTransactions } = await import('./comparison.ts');

  const transaction = {
    reference: 'TXN-104',
    date: '2026-12-01',
    amountText: '125.50',
    amountStatus: 'valid',
    cents: 12550,
    description: 'Office supplies',
    transactionType: 'DEBIT',
    sourceIndex: 1,
  };

  const results = compareBankTransactions(
    { fileName: 'a.ofx', rows: [transaction, { ...transaction, sourceIndex: 2 }], count: 2, format: 'ofx' },
    { fileName: 'b.qbo', rows: [transaction], count: 1, format: 'qbo' }
  );

  assert.equal(results.length, 1);
  assert.equal(results[0].category, 'duplicate');
});

test('flags bank transactions without references for human review', async () => {
  const { compareBankTransactions } = await import('./comparison.ts');

  const transaction = {
    reference: '',
    date: '2026-12-01',
    amountText: '125.50',
    amountStatus: 'valid',
    cents: 12550,
    description: 'Unreferenced transaction',
    transactionType: 'DEBIT',
    sourceIndex: 1,
  };

  const results = compareBankTransactions(
    { fileName: 'a.ofx', rows: [transaction], count: 1, format: 'ofx' },
    { fileName: 'b.qbo', rows: [], count: 0, format: 'qbo' }
  );

  assert.equal(results.length, 1);
  assert.equal(results[0].category, 'review');
});

test('flags bank transactions with invalid amounts for human review', async () => {
  const { compareBankTransactions } = await import('./comparison.ts');

  const transaction = {
    reference: 'TXN-105',
    date: '2026-12-01',
    amountText: 'invalid',
    amountStatus: 'invalid',
    cents: null,
    description: 'Unclear amount',
    transactionType: 'DEBIT',
    sourceIndex: 1,
  };

  const results = compareBankTransactions(
    { fileName: 'a.ofx', rows: [transaction], count: 1, format: 'ofx' },
    { fileName: 'b.qbo', rows: [transaction], count: 1, format: 'qbo' }
  );

  assert.equal(results[0].category, 'review');
});

test('parses MT940 transactions and extracts references, dates and amounts', async () => {
  const { parseMt940Transactions } = await import('./bank-parser.ts');

  const statement = `
:20:STATEMENT001
:25:123456789
:28C:00001/001
:60F:C261201EUR1000,00
:61:2612021202D125,50NTRFNONREF//BANKREF001
:86:Office Supplies
:61:261203C300,00NTRFNONREF//BANKREF002
:86:Customer Payment
:62F:C261203EUR1174,50
`;

  const rows = parseMt940Transactions(statement);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].date, '2026-12-02');
  assert.equal(rows[0].amountText, '-125.50');
  assert.equal(rows[0].cents, -12550);
  assert.equal(rows[0].reference, 'BANKREF001');
  assert.equal(rows[0].description, 'Office Supplies');
  assert.equal(rows[1].date, '2026-12-03');
  assert.equal(rows[1].amountText, '300.00');
  assert.equal(rows[1].reference, 'BANKREF002');
  assert.equal(rows[1].description, 'Customer Payment');
});

test('keeps MT940 transactions without bank references for human review', async () => {
  const { parseMt940Transactions } = await import('./bank-parser.ts');

  const statement = `
:61:261204D75,00NTRFNONREF
:86:Unreferenced transaction
`;

  const rows = parseMt940Transactions(statement);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].reference, '');
  assert.equal(rows[0].amountText, '-75.00');
});

test('rejects MT940 statements without valid transactions', async () => {
  const { parseMt940Transactions } = await import('./bank-parser.ts');

  assert.throws(
    () => parseMt940Transactions(':20:EMPTY\\n:25:123456'),
    /MT940|transaction/i
  );
});


test('parses BAI2 transactions with dates, references and debit or credit amounts', async () => {
  const { parseBai2Transactions } = await import('./bank-parser.ts');

  const statement = `
01,ORIGINATOR,RECEIVER,260,261203,1200,1,80/
02,ORIGINATOR,RECEIVER,1,261203,1200,USD/
03,ACCOUNT123,USD,010/
16,165,12550,0,BANKREF001,CUSTREF001,Office Supplies/
88,Additional transaction details/
16,475,30000,0,BANKREF002,CUSTREF002,Outgoing Payment/
49,0,2/
98,0,1,2/
99,0,1,2/
`;

  const rows = parseBai2Transactions(statement);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].date, '2026-12-03');
  assert.equal(rows[0].amountText, '125.50');
  assert.equal(rows[0].reference, 'BANKREF001');
  assert.match(rows[0].description, /Office Supplies/);
  assert.match(rows[0].description, /Additional transaction details/);
  assert.equal(rows[1].amountText, '-300.00');
  assert.equal(rows[1].reference, 'BANKREF002');
});

test('rejects BAI2 statements without transaction detail records', async () => {
  const { parseBai2Transactions } = await import('./bank-parser.ts');

  assert.throws(
    () => parseBai2Transactions('01,ORIGINATOR,RECEIVER,260,261203,1200,1,80/'),
    /BAI2|transaction/i
  );
});


test('accepts and parses an uploaded BAI2 bank file', async () => {
  const statement = [
    '01,ORIGINATOR,RECEIVER,260,261203,1200,1,80/',
    '02,ORIGINATOR,RECEIVER,1,261203,1200,USD/',
    '03,ACCOUNT123,USD,010/',
    '16,165,12550,0,BANKREF001,CUSTREF001,Office Supplies/',
    '49,12550,1/',
    '98,12550,1,1/',
    '99,12550,1,1/',
  ].join('\n');

  const file = makeCsvFile('bank-test.bai2', statement);
  const result = await parseUploadedBankFile(file);

  assert.equal(result.format, 'bai2');
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].reference, 'BANKREF001');
  assert.equal(result.rows[0].amountText, '125.50');
});