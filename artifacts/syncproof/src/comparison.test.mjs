import assert from 'node:assert/strict';
import test from 'node:test';
import { compareRows, compareMultipleFiles, CUSTOMER_NAME_DIFFERENCE_EXPLANATION } from './comparison.ts';

function record(number, customer, amount, sourceIndex, issues = []) {
  return {
    number,
    key: number.trim().toLowerCase(),
    customer,
    date: '2026-10-10',
    amountText: (amount / 100).toFixed(2),
    amountStatus: 'valid',
    cents: amount,
    issues,
    sourceIndex,
  };
}
function compare(aRows, bRows) {
  return compareRows(
    { fileName: 'file-a.csv', rows: aRows, count: aRows.length },
    { fileName: 'file-b.csv', rows: bRows, count: bRows.length },
  );
}

test('flags INV-2001 customer-name difference when invoice number and amount match', () => {
  const [result] = compare(
    [record('INV-2001', 'Northstar Cooling', 200000, 2)],
    [record('INV-2001', 'Northstar Services', 200000, 2)],
  );

  assert.equal(result.number, 'INV-2001');
  assert.equal(result.type, 'Customer name differs');
  assert.equal(result.category, 'customer-name-difference');
  assert.equal(result.comparison.invoiceNumber, 'Match');
  assert.equal(result.comparison.amount, 'Match');
  assert.equal(result.comparison.customerName, 'Difference detected');
  assert.equal(result.customerNameDifferent, true);
  assert.match(result.explanation, /Invoice number: Match\. Amount: Match\. Customer name: Difference detected\./);
  assert.ok(result.explanation.includes(CUSTOMER_NAME_DIFFERENCE_EXPLANATION));
  assert.match(result.explanation, /Northstar Cooling/);
  assert.match(result.explanation, /Northstar Services/);
});

test('keeps amount-difference detection and flags both fields when both differ', () => {
  const [result] = compare(
    [record('INV-2002', 'Northstar Cooling', 200000, 2)],
    [record('INV-2002', 'Northstar Services', 195000, 2)],
  );

  assert.equal(result.type, 'Amount differs');
  assert.equal(result.category, 'amount-difference');
  assert.equal(result.comparison.amount, 'Difference detected');
  assert.equal(result.comparison.customerName, 'Difference detected');
  assert.equal(result.customerNameDifferent, true);
  assert.equal(new Set([result.issueId]).size, 1);
});

test('continues reporting clean matches when compared fields agree', () => {
  const [result] = compare(
    [record('INV-2003', 'Northstar Cooling', 200000, 2)],
    [record('INV-2003', ' northstar   cooling ', 200000, 2)],
  );

  assert.equal(result.type, 'Matched');
  assert.equal(result.customerNameDifferent, false);
  assert.equal(result.comparison.customerName, 'Match');
});

test('preserves missing invoices on either side', () => {
  const results = compare(
    [record('INV-2004', 'Northstar Cooling', 200000, 2)],
    [record('INV-2005', 'Northstar Services', 180000, 2)],
  );

  assert.deepEqual(results.map((result) => result.type), ['Only in A', 'Only in B']);
  assert.ok(results.every((result) => result.category === 'missing'));
});

test('keeps duplicate invoice records for human review instead of auto-matching', () => {
  const results = compare(
    [
      record('INV-2006', 'Northstar Cooling', 200000, 2),
      record('INV-2006', 'Northstar Cooling', 200000, 3),
    ],
    [record('INV-2006', 'Northstar Cooling', 200000, 2)],
  );

  assert.equal(results.length, 3);
  assert.ok(results.every((result) => result.type === 'Needs review' && result.category === 'duplicate'));
  assert.equal(new Set(results.map((result) => result.issueId)).size, 1);
});
function multiFile(fileName, rows, id) {
  return { id, fileName, rows, count: rows.length, format: 'csv' };
}

test('matches an invoice consistently across three uploaded files', () => {
  const results = compareMultipleFiles([
    multiFile('sales.csv', [record('INV-3001', 'Acme Ltd', 12500, 2)], 'sales'),
    multiFile('accounting.csv', [record('INV-3001', 'Acme Ltd', 12500, 4)], 'accounting'),
    multiFile('records.csv', [record('INV-3001', 'Acme Ltd', 12500, 7)], 'records'),
  ]);

  assert.equal(results.length, 1);
  assert.equal(results[0].type, 'Matched');
  assert.equal(results[0].category, 'matched');
  assert.equal(results[0].sourceRecords.length, 3);
  assert.deepEqual(
    results[0].sourceRecords.map((item) => item.sourceFileName),
    ['sales.csv', 'accounting.csv', 'records.csv'],
  );
});

test('flags an invoice missing from one of three uploaded files', () => {
  const results = compareMultipleFiles([
    multiFile('sales.csv', [record('INV-3002', 'Acme Ltd', 12500, 2)], 'sales'),
    multiFile('accounting.csv', [record('INV-3002', 'Acme Ltd', 12500, 4)], 'accounting'),
    multiFile('records.csv', [], 'records'),
  ]);

  assert.equal(results.length, 1);
  assert.equal(results[0].category, 'missing');
  assert.equal(results[0].type, 'Needs review');
  assert.match(results[0].explanation, /records\.csv/);
});

test('flags duplicate invoice records within one of three uploaded files', () => {
  const results = compareMultipleFiles([
    multiFile('sales.csv', [
      record('INV-3003', 'Acme Ltd', 12500, 2),
      record('INV-3003', 'Different Customer', 12500, 3),
    ], 'sales'),
    multiFile('accounting.csv', [record('INV-3003', 'Acme Ltd', 12500, 4)], 'accounting'),
    multiFile('records.csv', [record('INV-3003', 'Acme Ltd', 12500, 7)], 'records'),
  ]);

  assert.equal(results.length, 1);
  assert.equal(results[0].category, 'duplicate');
  assert.equal(results[0].type, 'Needs review');
  assert.equal(results[0].customerNameDifferent, false);
  assert.equal(results[0].comparison.customerName, 'Not compared');
  assert.equal(results[0].sourceRecords.length, 4);
  assert.match(results[0].explanation, /sales\.csv contains 2 records/);
});

test('detects amount differences across three uploaded files', () => {
  const results = compareMultipleFiles([
    multiFile('sales.csv', [record('INV-3004', 'Acme Ltd', 12500, 2)], 'sales'),
    multiFile('accounting.csv', [record('INV-3004', 'Acme Ltd', 12500, 4)], 'accounting'),
    multiFile('records.csv', [record('INV-3004', 'Acme Ltd', 11000, 7)], 'records'),
  ]);

  assert.equal(results.length, 1);
  assert.equal(results[0].category, 'amount-difference');
  assert.equal(results[0].type, 'Amount differs');
  assert.equal(results[0].comparison.amount, 'Difference detected');
});

test('detects customer-name differences across three uploaded files', () => {
  const results = compareMultipleFiles([
    multiFile('sales.csv', [record('INV-3005', 'Acme Ltd', 12500, 2)], 'sales'),
    multiFile('accounting.csv', [record('INV-3005', 'Acme Limited', 12500, 4)], 'accounting'),
    multiFile('records.csv', [record('INV-3005', 'Acme Ltd', 12500, 7)], 'records'),
  ]);

  assert.equal(results.length, 1);
  assert.equal(results[0].category, 'customer-name-difference');
  assert.equal(results[0].type, 'Customer name differs');
  assert.equal(results[0].comparison.customerName, 'Difference detected');
});