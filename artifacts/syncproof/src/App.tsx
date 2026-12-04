import { type ChangeEvent, type DragEvent, type ReactNode, useMemo, useState, useSyncExternalStore } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import LandingPage from '@/pages/LandingPage';
import WaitlistPage from '@/pages/WaitlistPage';
import AdminPage from '@/pages/AdminPage';
import { Route, Switch, useLocation, Router as WouterRouter } from 'wouter';
import {
  ArrowDownToLine, ArrowRight, Check, CheckCircle2, ChevronDown, CircleAlert,
  ClipboardList, FileCheck2, FileDown, FileText, Fingerprint, HelpCircle,
  LockKeyhole, Search, ShieldCheck, Sparkles, Upload, X,
} from 'lucide-react';
import { parseUploadedFile, parseUploadedBankFile } from './file-parser';
import {
  compareMultipleFiles,
  compareBankTransactions,
  compareMultipleBankFiles,
  compareRows,
  parseAmount,
  type AmountStatus,
  type BankUploadData,
  type BankResultRow,
  type IssueCategory,
  type RecordRow,
  type ResultRow,
  type ResultType,
  type Side,
  type UploadData,
} from './comparison';

const queryClient = new QueryClient();

const DEMO_A = `invoice_number,customer_name,invoice_date,total_amount
INV-1001,Juniper & Slate Studio,2025-04-01,2000.00
INV-1002,Northline Workshop,2025-04-02,1500.00
INV-1003,"Morrow, Hale & Co.",2025-04-03,725.00
INV-1004,Harborlight Press,2025-04-04,960.00
INV-1004,Harborlight Press,2025-04-05,960.00
INV-1005,Fieldwork Design Office,2025-04-06,412.80
`;
const DEMO_B = `invoice_number,customer_name,invoice_date,total_amount
INV-1001,Juniper & Slate Studio,2025-04-01,2000.00
INV-1002,Northline Workshop,2025-04-02,1450.00
INV-1004,Harborlight Press,2025-04-07,960.00
INV-1006,Redwood Letterpress,2025-04-08,1180.25`;

function formatMoney(cents: number | null): string {
  if (cents === null) return '—';
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
}
function csvCell(value: string): string { return `"${value.replace(/"/g, '""')}"`; }
function htmlEscape(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character);
}
function explanationWithoutComparisonSummary(explanation: string): string {
  return explanation.replace(/^Invoice number: [^.]+\. Amount: [^.]+\. Customer name: [^.]+\.\s*/, '');
}
function downloadFile(name: string, contents: string, contentType = 'text/csv;charset=utf-8') {
  const blob = new Blob([contents], { type: contentType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; anchor.click();
  URL.revokeObjectURL(url);
}
function demoDownload(side: Side) {
  downloadFile(side === 'A' ? 'reconciliation-sample-business-invoices.csv' : 'reconciliation-sample-accounting-invoices.csv', side === 'A' ? DEMO_A : DEMO_B);
}

const subscribeToNormalizedLocation = (callback: () => void) => {
  const events = ['popstate', 'pushState', 'replaceState', 'hashchange'];
  events.forEach((event) => window.addEventListener(event, callback));
  return () => events.forEach((event) => window.removeEventListener(event, callback));
};

const getNormalizedPathname = () => {
  const pathname = window.location.pathname;
  const wrapped = pathname.match(/^\/https?:\/[^/]+(\/.*)?$/);
  return wrapped ? wrapped[1] || '/' : pathname;
};

function useNormalizedLocation() {
  const pathname = useSyncExternalStore(
    subscribeToNormalizedLocation,
    getNormalizedPathname,
    () => '/'
  );

  const navigate = (to: string, options?: { replace?: boolean; state?: unknown }) => {
    window.history[options?.replace ? 'replaceState' : 'pushState'](
      options?.state ?? null,
      '',
      to
    );
  };

  return [pathname, navigate] as [string, (to: string, options?: { replace?: boolean; state?: unknown }) => void];
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter hook={useNormalizedLocation} base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function Router() {
  const [location] = useLocation();
  return (
    <div>
      <Switch>
        <Route path="/" component={LandingPage} />
        <Route path="/apply" component={WaitlistPage} />
        <Route path="/app" component={Home} />
        <Route path="/admin" component={AdminPage} />
        <Route component={NotFound} />
      </Switch>
    </div>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function Home() {
  const [files, setFiles] = useState<{ A: UploadData | null; B: UploadData | null }>({ A: null, B: null });
  const [errors, setErrors] = useState<{ A: string; B: string }>({ A: '', B: '' });
  const [results, setResults] = useState<ResultRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('All results');
  const [dragging, setDragging] = useState<Side | null>(null);
  const [additionalFiles, setAdditionalFiles] = useState<UploadData[]>([]);
  const activeFiles = [files.A, files.B, ...additionalFiles].filter((file): file is UploadData => Boolean(file));
  const [additionalError, setAdditionalError] = useState('');
  const [bankFiles, setBankFiles] = useState<BankUploadData[]>([]);
  const [bankErrors, setBankErrors] = useState('');
  const [bankResults, setBankResults] = useState<BankResultRow[] | null>(null);
  const [bankLoading, setBankLoading] = useState(false);
  const [history, setHistory] = useState<Array<{ id: string; type: 'Invoice' | 'Bank'; fileNames: string[]; summary: Record<string, number>; createdAt: string; invoiceFiles?: { A: UploadData | null; B: UploadData | null; additional: UploadData[] }; invoiceResults?: ResultRow[]; bankFiles?: BankUploadData[]; bankResults?: BankResultRow[] }>>(() => {
    try { return JSON.parse(localStorage.getItem('reconciliation-history-v1') || '[]'); }
    catch { return []; }
  });
  const saveHistoryEntry = (type: 'Invoice' | 'Bank', fileNames: string[], summary: Record<string, number>) => {
    const next = [{ id: crypto.randomUUID(), type, fileNames, summary, createdAt: new Date().toISOString(), invoiceFiles: type === 'Invoice' ? { A: files.A, B: files.B, additional: additionalFiles } : undefined, invoiceResults: type === 'Invoice' ? results ?? undefined : undefined, bankFiles: type === 'Bank' ? bankFiles : undefined, bankResults: type === 'Bank' ? bankResults ?? undefined : undefined }, ...history].slice(0, 50);
    setHistory(next);
    try { localStorage.setItem('reconciliation-history-v1', JSON.stringify(next)); } catch {}
  };
  const reopenHistoryEntry = (entry: typeof history[number]) => {
  if (entry.type === 'Invoice' && entry.invoiceFiles && entry.invoiceResults) {
    setFiles({ A: entry.invoiceFiles.A, B: entry.invoiceFiles.B });
    setAdditionalFiles(entry.invoiceFiles.additional);
    setResults(entry.invoiceResults);
    setBankFiles([]);
    setBankResults(null);
  } else if (entry.type === 'Bank' && entry.bankFiles && entry.bankResults) {
    setBankFiles(entry.bankFiles);
    setBankResults(entry.bankResults);
    setFiles({ A: null, B: null });
    setAdditionalFiles([]);
    setResults(null);
  } else {
    return;
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
};
const deleteHistoryEntry = (id: string) => {
    const next = history.filter((entry) => entry.id !== id);
    setHistory(next);
    try { localStorage.setItem('reconciliation-history-v1', JSON.stringify(next)); } catch {}
  };

  const processBankFile = async (file?: File) => {
    if (!file) return;
    setBankErrors('');
    try {
      const { rows, format } = await parseUploadedBankFile(file);
      if (!rows.length) throw new Error('No bank transactions were found.');
      setBankFiles((old) => [...old, { fileName: file.name, rows, count: rows.length, format }]);
      setBankResults(null);
    } catch (error) {
      setBankErrors(error instanceof Error ? error.message : 'Could not read this bank file.');
    }
  };

  const exportBankResults = () => {
    if (!bankResults) return;

    const csvCell = (value: unknown) =>
      '"' + String(value ?? '').replace(/"/g, '""') + '"';

    const headers = [
      'Transaction Reference',
      ...bankFiles.flatMap((_file, index) => {
        const source = String.fromCharCode(65 + index);
        return [`Source ${source} Date`, `Source ${source} Amount`, `Source ${source} Description`];
      }),
      'Reconciliation Result',
      'Review Notes',
    ];

    const resultLabels: Record<string, string> = {
      matched: 'Matched',
      'amount-difference': 'Amount Difference',
      'date-difference': 'Date Difference',
      missing: 'Missing Transaction',
      duplicate: 'Duplicate Reference',
      review: 'Needs Review',
    };

    const lines = bankResults.map((row) => [
      row.reference || 'No reference',
      ...bankFiles.flatMap((_file, index) => {
        const transaction = row.sources?.[index]?.transaction ?? null;
        return [
          transaction?.date ?? '',
          transaction?.amountText ?? '',
          transaction?.description ?? '',
        ];
      }),
      resultLabels[row.category] ?? row.category,
      row.explanation,
    ].map(csvCell).join(','));

    downloadFile(
      'bank-reconciliation-review.csv',
      [headers.map(csvCell).join(','), ...lines].join('\r\n')
    );
  };
  const runBankComparison = () => {
    if (bankFiles.length < 2) return;
    setBankLoading(true);
    const comparison = compareMultipleBankFiles(bankFiles);
    setBankResults(comparison);
    setBankLoading(false);
  };
  const processFile = async (side: Side, file?: File) => {
    if (!file) return;
    setErrors((old) => ({ ...old, [side]: '' }));
    try {
      const { rows, format } = await parseUploadedFile(file);
      if (!rows.length) throw new Error('The file contains no invoice records.');
      setFiles((old) => ({ ...old, [side]: { fileName: file.name, rows, count: rows.length, format } }));
      setResults(null);
      setSearch('');
    } catch (error) {
      setFiles((old) => ({ ...old, [side]: null }));
      setResults(null);
      setErrors((old) => ({ ...old, [side]: error instanceof Error ? error.message : 'Could not read this file. Check its format and try again.' }));
    }
  };

  const processAdditionalFile = async (file: File) => {
    setAdditionalError('');
    try {
      const { rows, format } = await parseUploadedFile(file);
      if (!rows.length) throw new Error('The file contains no invoice records.');
      setAdditionalFiles((old) => [...old, {
        id: crypto.randomUUID(),
        fileName: file.name,
        rows,
        count: rows.length,
        format,
      }]);
      setResults(null);
      setSearch('');
    } catch (error) {
      setAdditionalError(error instanceof Error ? error.message : 'Could not read this file. Check its format and try again.');
    }
  };
  const handleChange = (side: Side) => (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    void processFile(side, input.files?.[0]).finally(() => { input.value = ''; });
  };
  const handleDrop = (side: Side) => (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault(); setDragging(null); void processFile(side, event.dataTransfer.files?.[0]);
  };
  const runComparison = () => {
    const allFiles = [files.A, files.B, ...additionalFiles].filter((file): file is UploadData => Boolean(file));
    if (allFiles.length < 2) return;
    setLoading(true);
    window.setTimeout(() => { setResults(compareMultipleFiles(activeFiles)); setLoading(false); }, 220);
  };
  const visibleResults = useMemo(() => {
    if (!results) return [];
    return results.filter((row) => {
      const matchesFilter = filter === 'All results'
        || (filter === 'Flagged for review' ? row.type !== 'Matched' : filter === 'Customer name differs' ? row.customerNameDifferent : row.type === filter);
      const term = search.trim().toLowerCase();
      return matchesFilter && (!term || `${row.number} ${row.customer} ${row.a?.customer ?? ''} ${row.b?.customer ?? ''} ${row.explanation} ${row.type} ${(row.sourceRecords ?? []).map((source) => `${source.sourceFileName} ${source.record.customer} ${source.record.amountText}`).join(' ')}`.toLowerCase().includes(term));
    });
  }, [results, filter, search]);
  const groupedResults = useMemo(() => {
    const groups = new Map<string, ResultRow[]>();
    (results ?? []).forEach((row) => groups.set(row.issueId, [...(groups.get(row.issueId) ?? []), row]));
    return Array.from(groups, ([issueId, rows]) => ({ issueId, rows }));
  }, [results]);
  const counts = useMemo(() => {
    const flaggedGroups = groupedResults.filter(({ rows }) => rows.some((row) => row.type !== 'Matched'));
    const affectedSourceRows = new Set<string>();
    flaggedGroups.forEach(({ rows }) => rows.forEach((row) => {
      if (row.sourceRecords?.length) {
        row.sourceRecords.forEach((source) => {
          affectedSourceRows.add(`${source.sourceId}:${source.record.sourceIndex}`);
        });
      } else {
        if (row.a) affectedSourceRows.add(`A:${row.a.sourceIndex}`);
        if (row.b) affectedSourceRows.add(`B:${row.b.sourceIndex}`);
      }
    }));
    return {
      uniqueIssues: flaggedGroups.length,
      affectedSourceRows: affectedSourceRows.size,
      matched: groupedResults.filter(({ rows }) => rows[0]?.category === 'matched').length,
      amountDifferences: groupedResults.filter(({ rows }) => rows[0]?.category === 'amount-difference').length,
      customerNameDifferences: groupedResults.filter(({ rows }) => rows.some((row) => row.customerNameDifferent)).length,
      missingRecords: groupedResults.filter(({ rows }) => rows[0]?.category === 'missing').length,
      duplicateInvoices: groupedResults.filter(({ rows }) => rows[0]?.category === 'duplicate').length,
      needsReview: groupedResults.filter(({ rows }) => rows.some((row) =>
        row.category === 'review' || row.additionalCategories.includes('review'),
      )).length,
      flaggedRows: (results ?? []).filter((row) => row.type !== 'Matched').length,
      fileARecords: files.A?.count ?? 0,
      fileBRecords: files.B?.count ?? 0,
    };
  }, [groupedResults, results, files]);
  const amountCell = (record: RecordRow | null): ReactNode => {
    if (!record) return <span className="empty-value">Not found</span>;
    if (record.amountStatus === 'blank') return <span className="invalid-amount-value">Blank amount</span>;
    if (record.amountStatus === 'invalid') {
      return <span className="invalid-amount-value" title="Original total_amount value">{`Invalid: ${record.amountText}`}</span>;
    }
    return formatMoney(record.cents);
  };
  const exportReport = () => {
    if (!results) return;
    const cols = [
      'invoice_number',
      'customer_name',
      'source_file',
      'source_row',
      'invoice_date',
      'amount',
      'Reconciliation Result',
      'human_review_note',
    ];
    const flagged = results.filter((row) => row.type !== 'Matched');
    const lines = flagged.flatMap((row) => {
      const sources = row.sourceRecords ?? [
        ...(row.a ? [{ sourceId: 'A', sourceFileName: files.A?.fileName ?? 'File A', record: row.a }] : []),
        ...(row.b ? [{ sourceId: 'B', sourceFileName: files.B?.fileName ?? 'File B', record: row.b }] : []),
      ];
      return sources.map(({ sourceFileName, record }) => {
        const amount = record.amountStatus === 'valid' && record.cents !== null
          ? (record.cents / 100).toFixed(2)
          : record.amountText;
        return [
          row.number,
          record.customer,
          sourceFileName,
          String(record.sourceIndex),
          record.date,
          amount,
          row.type,
          row.explanation,
        ].map((value) => csvCell(value)).join(',');
      });
    });
    downloadFile('reconciliation-review.csv', [cols.join(','), ...lines].join('\r\n'));
  };
  const downloadSimpleReport = () => {
    if (!results) return;
    const uniqueRecords = (rows: ResultRow[], side: 'a' | 'b') => {
      const records = new Map<number, RecordRow>();
      rows.forEach((row) => { const record = row[side]; if (record) records.set(record.sourceIndex, record); });
      return Array.from(records.values());
    };
    const reportMoney = (cents: number | null | undefined) => cents === null || cents === undefined ? 'Not provided or unreadable' : `$${formatMoney(cents)}`;
    const reportAmount = (record: RecordRow) => {
      if (record.amountStatus === 'blank') return 'Blank total_amount';
      if (record.amountStatus === 'invalid') return `Invalid original value: "${record.amountText}"`;
      return reportMoney(record.cents);
    };
    const recordsMoney = (records: RecordRow[]) => records.length ? records.map(reportAmount).join('; ') : '—';
    const customerNames = (aRecords: RecordRow[], bRecords: RecordRow[], fallback: string) =>
      Array.from(new Set([...aRecords, ...bRecords].map((record) => record.customer).filter(Boolean))).join(' / ') || fallback || 'Customer not provided';
    const reportGroups = groupedResults.map(({ issueId, rows }) => ({ issueId, rows, result: rows[0] })).filter((group) => group.result);
    const hasCategory = (rows: ResultRow[], category: IssueCategory) => rows.some((row) =>
      row.category === category || row.additionalCategories.includes(category),
    );
    const amountDifferenceGroups = reportGroups.filter(({ rows }) => hasCategory(rows, 'amount-difference'));
    const customerNameDifferenceGroups = reportGroups.filter(({ rows }) => rows.some((row) => row.customerNameDifferent));
    const missingGroups = reportGroups.filter(({ rows }) => hasCategory(rows, 'missing'));
    const duplicateGroups = reportGroups.filter(({ rows }) => hasCategory(rows, 'duplicate'));
    const matchedGroups = reportGroups.filter(({ result }) => result?.category === 'matched');
    const reviewGroups = reportGroups.filter(({ rows }) => hasCategory(rows, 'review'));

    const renderTable = (headers: string[], rows: string[][], emptyMessage: string) => `
      <div class="table-wrap"><table><thead><tr>${headers.map((header) => `<th>${htmlEscape(header)}</th>`).join('')}</tr></thead>
      <tbody>${rows.length
        ? rows.map((row) => {
          const primaryCells = row.slice(0, headers.length);
          const detailCells = row.slice(headers.length);
          const detailLabels = ['What this means', 'Recommended next step'];
          const details = detailCells.map((cell, index) => `<div class="detail-note"><strong>${htmlEscape(detailLabels[index] ?? 'Additional details')}</strong><span>${htmlEscape(cell)}</span></div>`).join('');
          return `<tr>${primaryCells.map((cell) => `<td>${htmlEscape(cell)}</td>`).join('')}</tr>${details ? `<tr class="detail-row"><td colspan="${headers.length}"><div class="detail-grid">${details}</div></td></tr>` : ''}`;
        }).join('')
        : `<tr><td class="empty-cell" colspan="${headers.length}">${htmlEscape(emptyMessage)}</td></tr>`}
      </tbody></table></div>`;
    const renderSection = (title: string, description: string, headers: string[], rows: string[][], emptyMessage: string) => `
      <section class="report-section">
        <div class="section-heading"><div><p class="eyebrow">INVOICE DETAILS</p><h2>${htmlEscape(title)}</h2><p class="section-description">${htmlEscape(description)}</p></div><span class="section-count">${rows.length}</span></div>
        ${renderTable(headers, rows, emptyMessage)}
      </section>`;

    const recordsFor = (rows: ResultRow[]) => {
      const records = new Map<string, { sourceId: string; sourceFileName: string; record: RecordRow }>();
      rows.forEach((item) => (item.sourceRecords ?? []).forEach((source) => {
        records.set(`${source.sourceId}:${source.record.sourceIndex}`, source);
      }));
      return Array.from(records.values());
    };
    const sourceSummary = (rows: ResultRow[]) => recordsFor(rows)
      .map(({ sourceFileName, record }) => `${sourceFileName}: ${reportAmount(record)}`)
      .join(' · ') || 'No source details available';

    const amountDifferenceRows = amountDifferenceGroups.map(({ rows }) => {
      const row = rows[0];
      const records = recordsFor(rows);
      const values = records.map(({ record }) => record.cents).filter((value): value is number => value !== null && value !== undefined);
      const difference = values.length > 1 ? Math.max(...values) - Math.min(...values) : null;
      return [
        row.number || 'Invoice number unavailable',
        row.customer || 'Customer not provided',
        sourceSummary(rows),
        reportMoney(difference),
        'Amounts differ across uploaded source files. This difference alone does not confirm an error.',
        'Compare the original invoice with each source record. Confirm the correct amount before making changes.',
      ];
    });

    const customerNameDifferenceRows = customerNameDifferenceGroups.map(({ rows }) => {
      const row = rows[0];
      const names = recordsFor(rows).map(({ sourceFileName, record }) => `${sourceFileName}: ${record.customer || 'Not provided'}`);
      return [
        row.number || 'Invoice number unavailable',
        row.customer || 'Customer not provided',
        names.join(' · ') || 'Customer names unavailable',
        'Customer names differ across source files. Confirm whether the names refer to the same customer.',
        'Check the original invoice or customer records with the responsible person.',
      ];
    });

    const missingRows = missingGroups.map(({ rows }) => {
      const row = rows[0];
      const records = recordsFor(rows);
      const presentIds = new Set(records.map((source) => source.sourceId));
      const missingFrom = activeFiles
        .map((file, index) => ({ id: file.id || `file-${index + 1}`, name: file.fileName }))
        .filter((file) => !presentIds.has(file.id))
        .map((file) => file.name);
      return [
        row.number || 'Invoice number unavailable',
        row.customer || 'Customer not provided',
        records.map((source) => source.sourceFileName).join(' · ') || 'Unknown source',
        missingFrom.join(' · ') || 'No missing source identified',
        sourceSummary(rows),
        'Check that all files cover the same dates and filters. Confirm whether this invoice should appear in each missing source.',
      ];
    });

    const duplicateRows = duplicateGroups.map(({ rows }) => {
      const row = rows[0];
      const records = recordsFor(rows);
      const perSource = new Map<string, number>();
      records.forEach(({ sourceFileName }) => perSource.set(sourceFileName, (perSource.get(sourceFileName) ?? 0) + 1));
      return [
        row.number || 'Invoice number unavailable',
        row.customer || 'Customer not provided',
        Array.from(perSource.entries()).map(([name, count]) => `${name}: ${count}`).join(' · '),
        sourceSummary(rows),
        'Repeated invoice numbers make automatic pairing uncertain. Review each source row against the original invoice.',
      ];
    });

    const matchedRows = matchedGroups.map(({ rows }) => {
      const row = rows[0];
      return [
        row.number || 'Invoice number unavailable',
        row.customer || 'Customer not provided',
        sourceSummary(rows),
        'Invoice number, amount, and customer name agree across the uploaded files. Invoice dates are context only and are not compared.',
      ];
    });

    const reviewRows = reviewGroups.map(({ rows }) => {
      const row = rows[0];
      return [
        row.number || 'Not provided',
        row.customer || 'Customer not provided',
        sourceSummary(rows),
        rows.map((item) => item.explanation).filter(Boolean).join(' '),
        'Check the original source rows and confirm missing or invalid details before correcting records.',
      ];
    });    const summaryCards = [
      ['Unique invoice issues', counts.uniqueIssues, 'Distinct invoice numbers flagged'],
      ['Successfully matched', counts.matched, 'Invoice number, amount, and customer name agree'],
      ['Amount differences', counts.amountDifferences, 'Amounts differ between files'],
      ['Customer name differences', counts.customerNameDifferences, 'Review names for the same invoice'],
      ['Missing invoices', counts.missingRecords, 'Not present in every source'],
      ['Duplicate invoices', counts.duplicateInvoices, 'Repeated invoice numbers'],
      ['Other records requiring review', counts.needsReview, 'Could not be compared reliably'],
    ];
    const generatedAt = new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
    const reportHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Reconciliation — Invoice Comparison Report</title>
  <style>
:root {
  color-scheme: dark;
  --ink: #e6edf7;
  --muted: #94a3b8;
  --line: #26364c;
  --paper: #101a2a;
  --canvas: #080d18;
  --blue: #2563eb;
  --bright: #60a5fa;
  --amber: #fbbf24;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--canvas);
  color: var(--ink);
  font: 15px/1.55 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
}
.page { max-width: 1120px; margin: 0 auto; padding: 42px 28px 64px; }
.masthead {
  display: flex; align-items: center; justify-content: space-between;
  gap: 24px; border-bottom: 1px solid var(--line); padding-bottom: 22px;
}
.brand { display: flex; align-items: center; gap: 12px; font-weight: 750; letter-spacing: -.03em; font-size: 21px; }
.brand-mark {
  width: 40px; height: 40px; border-radius: 12px;
  background: linear-gradient(145deg,#2563eb,#60a5fa);
  color: white; display: grid; place-items: center; font-size: 20px;
  box-shadow: 0 0 24px #2563eb40;
}
.brand-copy { display: flex; flex-direction: column; gap: 2px; }
.brand-copy strong { color: #f8fafc; }
.brand-copy small { color: var(--bright); font-size: 9px; letter-spacing: 2px; }
.report-meta { text-align: right; color: var(--muted); font-size: 12px; }
.report-meta strong { display: block; color: var(--ink); font-size: 13px; font-weight: 650; }
.hero { padding: 34px 0 26px; }
.eyebrow { margin: 0 0 7px; color: var(--bright); font-size: 10px; font-weight: 750; letter-spacing: .14em; }
.hero h1 { margin: 0; font-size: clamp(28px,4vw,38px); line-height: 1.14; letter-spacing: -.045em; }
.hero .lede { max-width: 720px; margin: 11px 0 0; color: var(--muted); font-size: 15px; }
.file-summary { display: grid; grid-template-columns: repeat(auto-fit,minmax(220px,1fr)); gap: 14px; margin: 4px 0 18px; }
.file-card,.summary-panel,.report-section,.disclaimer {
  background: var(--paper); border: 1px solid var(--line); border-radius: 14px;
}
.file-card { padding: 18px 20px; display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; }
.file-label { display: block; color: var(--muted); font-size: 10px; letter-spacing: .12em; font-weight: 750; }
.file-name { margin: 5px 0 0; font-weight: 650; overflow-wrap: anywhere; }
.record-count { white-space: nowrap; color: var(--bright); font-weight: 750; font-size: 18px; }
.record-count small { display: block; color: var(--muted); font-size: 10px; font-weight: 550; text-align: right; }
.summary-panel { padding: 20px; margin-bottom: 26px; }
.panel-title { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
.panel-title h2 { margin: 0; font-size: 17px; letter-spacing: -.02em; }
.panel-title span { color: var(--muted); font-size: 12px; }
.summary-grid { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 10px; }
.summary-item { padding: 13px 14px; border-radius: 10px; background: #142238; min-height: 85px; border: 1px solid #263b57; }
.summary-item strong { display: block; color: var(--bright); font-size: 24px; line-height: 1.1; }
.summary-item span { display: block; margin-top: 6px; font-size: 11px; font-weight: 650; }
.summary-item small { display: block; color: var(--muted); font-size: 10px; margin-top: 2px; }
.count-note { margin: 15px 0 0; color: var(--muted); font-size: 11px; }
.report-section { padding: 22px; margin: 18px 0; }
.section-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 14px; margin-bottom: 14px; }
.section-heading h2 { margin: 0; font-size: 19px; letter-spacing: -.025em; }
.section-description { margin: 5px 0 0; color: var(--muted); font-size: 12px; }
.section-count {
  min-width: 32px; height: 32px; display: grid; place-items: center;
  border-radius: 9px; background: #17345a; color: var(--bright); font-size: 13px; font-weight: 750;
}
.table-wrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: 12px; min-width: 600px; }
th { text-align: left; color: var(--bright); font-size: 9px; letter-spacing: .08em; text-transform: uppercase; font-weight: 750; padding: 10px 11px; border-bottom: 1px solid var(--line); white-space: nowrap; }
td { vertical-align: top; padding: 12px 11px; border-bottom: 1px solid #26364c; max-width: 320px; overflow-wrap: anywhere; }
tbody tr:last-child td { border-bottom: 0; }
.empty-cell { color: var(--muted); padding: 16px 11px; }
.detail-row td { max-width: none; background: #0c1728; padding: 10px 13px 13px; border-bottom: 1px solid var(--line); }
.detail-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px 24px; }
.detail-note strong { display: block; color: var(--bright); font-size: 9px; letter-spacing: .06em; text-transform: uppercase; margin-bottom: 3px; }
.detail-note span { display: block; color: #b8c7d9; font-size: 11px; line-height: 1.5; }
.disclaimer { padding: 17px 19px; border-left: 4px solid var(--amber); margin-top: 23px; }
.disclaimer strong { display: block; font-size: 12px; margin-bottom: 4px; }
.disclaimer p { margin: 0; color: var(--muted); font-size: 11px; }
.footer { padding-top: 20px; color: var(--muted); font-size: 10px; text-align: center; }
@media(max-width:700px) {
  .page { padding: 24px 15px 38px; }
  .masthead { align-items: flex-start; }
  .report-meta { font-size: 10px; }
  .brand { font-size: 19px; }
  .file-summary { grid-template-columns: 1fr; }
  .file-card { padding: 15px; }
  .summary-panel { padding: 16px; }
  .summary-grid { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .report-section { padding: 16px; margin: 14px 0; }
  .panel-title { align-items: flex-start; flex-direction: column; gap: 3px; }
  .detail-grid { grid-template-columns: 1fr; gap: 8px; }
}
@media print {
  :root { color-scheme: light; }
  body { background: #fff; color: #111827; }
  .page { max-width: none; padding: 0; }
  .file-card,.summary-panel,.report-section,.disclaimer { break-inside: avoid; box-shadow: none; }
  .report-section { break-inside: auto; }
  .table-wrap { overflow: visible; }
  table { min-width: 0; font-size: 9px; }
  th,td { padding: 7px; }
  .section-heading { break-after: avoid; }
  .footer { padding-bottom: 10px; }
}
  </style>
</head>
<body>
  <main class="page">
    <header class="masthead">
      <div class="brand"><span class="brand-mark" aria-hidden="true">O</span><span class="brand-copy"><strong>Reconciliation</strong><small>BY OLMYQ</small></span></div>
      <div class="report-meta"><strong>Invoice Comparison Report</strong>Prepared ${htmlEscape(generatedAt)}</div>
    </header>
    <section class="hero"><p class="eyebrow">FINANCIAL RECORD REVIEW</p><h1>Invoice comparison</h1><p class="lede">A clear summary of how all uploaded source files compare. Flagged items are signals for a person to review, not a verdict on either set of records.</p></section>
    <section class="file-summary" aria-label="Compared files">
      ${activeFiles.map((file, index) => `<article class="file-card"><div><span class="file-label">SOURCE FILE ${index + 1}</span><p class="file-name">${htmlEscape(file.fileName)}</p></div><div class="record-count">${file.count}<small>records compared</small></div></article>`).join('')}
    </section>
    <section class="summary-panel" aria-label="Comparison summary">
      <div class="panel-title"><h2>At a glance</h2><span>${counts.uniqueIssues} unique invoice issue${counts.uniqueIssues === 1 ? '' : 's'}</span></div>
      <div class="summary-grid">${summaryCards.map(([label, count, detail]) => `<div class="summary-item"><strong>${count}</strong><span>${htmlEscape(String(label))}</span><small>${htmlEscape(String(detail))}</small></div>`).join('')}</div>
      <p class="count-note">${counts.affectedSourceRows} affected source rows across all uploaded files. Category totals may overlap; each invoice issue is counted once in the unique-issue total.</p>
    </section>
    ${renderSection('Amount differences', 'The invoice number appears across uploaded sources, but the amounts do not agree.', ['Invoice number', 'Customer', 'Source amounts', 'Amount range'], amountDifferenceRows, 'No amount differences were found.')}
    ${renderSection('Customer name differences', 'Invoice numbers identify potential matches, then customer names are compared across sources.', ['Invoice number', 'Customer reference', 'Names by source'], customerNameDifferenceRows, 'No customer name differences were found.')}
    ${renderSection('Missing invoices', 'These invoice numbers are absent from one or more uploaded source files.', ['Invoice number', 'Customer', 'Present in', 'Missing from'], missingRows, 'No missing invoices were found.')}
    ${renderSection('Duplicate invoices', 'Repeated invoice numbers are not automatically paired.', ['Invoice number', 'Customer', 'Duplicate counts by source'], duplicateRows, 'No duplicate invoice numbers were found.')}
    ${renderSection('Successfully matched invoices', 'Invoice number, amount, and customer name agree across the uploaded files. Dates are context only and are not compared.', ['Invoice number', 'Customer', 'Source amounts'], matchedRows, 'No invoices matched across all uploaded files.')}
    ${renderSection('Other records requiring review', 'These records could not be compared reliably because identifying information or an amount needs attention.', ['Invoice number', 'Customer', 'Source details'], reviewRows, 'No other records require investigation.')}
    <aside class="disclaimer"><strong>Important: human review is required</strong><p>Reconciliation identifies differences for investigation. A flagged item does not by itself confirm an error, financial loss, or fraud. The source CSVs do not include currency metadata; dollar signs are used here for readability, so confirm the currency against the original exports.</p></aside>
    <footer class="footer">Generated locally by Reconciliation · Uploaded files are compared in this application and are not sent to external services.</footer>
  </main>
</body>
</html>`;
    downloadFile('olmyq-reconciliation-report.html', reportHtml, 'text/html;charset=utf-8');
  };
  const loadDemo = async () => {
    setAdditionalFiles([]); setAdditionalError(''); setResults(null);
    const a = new File([DEMO_A], 'fictional-business-invoices.csv', { type: 'text/csv' });
    const b = new File([DEMO_B], 'fictional-accounting-invoices.csv', { type: 'text/csv' });
    await processFile('A', a); await processFile('B', b);
  };
  const reset = () => {
    setFiles({ A: null, B: null }); setAdditionalFiles([]); setAdditionalError(''); setResults(null); setErrors({ A: '', B: '' }); setSearch(''); setFilter('All results');
  };

  return (
    <div className="app-frame">
      <aside className="sidebar">
        <div className="brand-lockup"><span className="brand-mark"><Fingerprint size={21} strokeWidth={1.8} /></span><span className="brand-text"><span className="display brand-name">Reconciliation</span><span className="brand-company">BY OLMYQ</span></span></div>
        <div className="sidebar-rule" />
        <div className="nav-caption">WORKSPACE</div>
        <a className="nav-item nav-active" href="#workspace" data-testid="link-workspace"><ClipboardList size={17} /><span>Invoice review</span><span className="nav-count">01</span></a>
        <div className="sidebar-note">
          <div className="sidebar-note-icon"><LockKeyhole size={15} /></div>
          <div><strong>Private by design</strong><p>Your files stay in this browser. Nothing is uploaded.</p></div>
        </div>
        <div className="sidebar-bottom"><div className="sidebar-rule" /><div className="sidebar-version">RECONCILIATION <span>·</span> BY OLMYQ</div><div className="sidebar-bottom-caption">No connections. No credentials. Just a careful comparison.</div></div>
      </aside>

      <main className="main-content" id="workspace">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><span className="crumb-slash">/</span><strong>Invoice review</strong></div>
          <div className="local-badge"><span className="local-dot" />LOCAL SESSION</div>
        </header>
        <div className="content-wrap page-enter">
          <section className="intro">
            <div className="intro-copy">
              <div className="eyebrow"><span className="eyebrow-line" />RECONCILIATION WORKSPACE</div>
              <h1 className="display">A clearer view<br /><span>of what changed.</span></h1>
              <p className="intro-description">Compare invoice exports side by side. Find records that deserve a second look—without connecting a single system.</p>
            </div>
            <div className="intro-stamp"><div className="stamp-icon"><ShieldCheck size={23} strokeWidth={1.6} /></div><div className="stamp-title">Private comparison</div><div className="stamp-caption">Processed on this device</div><div className="stamp-divider" /><div className="stamp-meta"><span>IDENTITY</span><span>INVOICE NUMBER</span></div></div>
          </section>

          <section className="upload-section" aria-labelledby="upload-heading">
            <div className="section-heading">
              <div className="section-index">01</div><div><h2 id="upload-heading" className="display">Bring your source files</h2><p>CSV and Excel files with the same four identifying columns.</p></div>
              <button className="text-button demo-button" onClick={loadDemo} data-testid="button-load-demo"><Sparkles size={14} />Try fictional sample</button>
            </div>
            <div className="upload-grid">
              {(['A', 'B'] as Side[]).map((side) => {
                const isReady = Boolean(files[side]);
                return <div key={side} className={`file-card ${isReady ? 'file-card-ready' : ''}`}>
                  <input id={`reconciliation-file-${side.toLowerCase()}`} type="file" accept=".csv,.xlsx,.xls,.pdf,text/csv,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" className="file-input-hidden" onChange={handleChange(side)} data-testid={`input-file-${side.toLowerCase()}`} />
                  <div className="file-card-top"><span className={`file-letter file-letter-${side.toLowerCase()}`}>{side}</span><div><div className="file-source">{side === 'A' ? 'BUSINESS MANAGEMENT' : 'ACCOUNTING'}</div><h3>{side === 'A' ? 'File A' : 'File B'} <span>{side === 'A' ? 'Invoice export' : 'Invoice export'}</span></h3></div><button className="demo-download" onClick={() => demoDownload(side)} aria-label={`Download fictional File ${side} example`} data-testid={`button-download-sample-${side.toLowerCase()}`}><ArrowDownToLine size={15} /><span>Sample CSV</span></button></div>
                  <div className={`drop-zone ${dragging === side ? 'drop-zone-active' : ''} ${isReady ? 'drop-zone-loaded' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(side); }} onDragLeave={() => setDragging(null)} onDrop={handleDrop(side)} data-testid={`dropzone-file-${side.toLowerCase()}`}>
                    <label htmlFor={`reconciliation-file-${side.toLowerCase()}`} className="drop-zone-label">
                      {isReady ? <><div className="drop-icon loaded-icon"><Check size={18} /></div><div className="drop-copy"><strong data-testid={`status-file-${side.toLowerCase()}`}>{files[side]?.fileName}</strong><span>{files[side]?.count} invoice {files[side]?.count === 1 ? 'record' : 'records'} · File structure validated</span></div><span className="drop-arrow"><ArrowRight size={15} /></span></> : <><div className="drop-icon"><Upload size={17} /></div><div className="drop-copy"><strong>Drop your file here <span>or <u>browse files</u></span></strong><span>CSV, Excel or PDF report · .csv, .xlsx, .xls, .pdf</span></div><div className="drop-arrow"><ArrowRight size={15} /></div></>}
                    </label>
                    {isReady && <button type="button" className="remove-file" onClick={() => { setFiles((old) => ({ ...old, [side]: null })); setResults(null); }} aria-label={`Remove File ${side}`} data-testid={`button-remove-file-${side.toLowerCase()}`}><X size={16} /></button>}
                  </div>
                  {errors[side] && <div className="upload-error" role="alert" data-testid={`error-file-${side.toLowerCase()}`}><CircleAlert size={15} /><span>{errors[side]}</span></div>}
                  <div className="column-hint"><span className="hint-label">REQUIRED COLUMNS</span><span className="mono">invoice_number · customer_name · invoice_date · total_amount</span></div>
                </div>;
              })}
            </div>
            <div className="additional-upload-panel">
              <div className="additional-upload-copy">
                <strong>Add more source files</strong>
                <span>Optional · Include additional CSV, Excel or PDF files in the same comparison.</span>
              </div>
              <label className="outline-button" htmlFor="additional-csv-files">
                <Upload size={15} /> Add files
              </label>
              <input
                id="additional-csv-files"
                type="file"
                accept=".csv,.xlsx,.xls,.pdf,text/csv,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                multiple
                className="file-input-hidden"
                onChange={(event) => {
                  const selected = Array.from(event.currentTarget.files ?? []);
                  selected.forEach((file) => void processAdditionalFile(file));
                  event.currentTarget.value = '';
                }}
              />
              {additionalError && <div className="upload-error" role="alert"><CircleAlert size={15} /><span>{additionalError}</span></div>}
              {additionalFiles.length > 0 && <div className="additional-file-list">
                {additionalFiles.map((file) => <div className="additional-file-item" key={file.id}>
                  <FileText size={15} />
                  <span>{file.fileName}</span>
                  <small>{file.count} records</small>
                  <button type="button" className="remove-file" onClick={() => {
                    setAdditionalFiles((old) => old.filter((item) => item.id !== file.id));
                    setResults(null);
                  }} aria-label={`Remove ${file.fileName}`}><X size={15} /></button>
                </div>)}
              </div>}
            </div>
            <div className="compare-row">
              <div className="compare-guidance">
                <div className="privacy-inline"><LockKeyhole size={14} /><span>Files are read and compared locally. No data leaves this browser.</span></div>
                {files.A && !files.B && <div className="upload-next-step" role="status"><Check size={13} />File A is loaded. Choose File B to continue.</div>}
                {files.A && files.B && <div className="upload-next-step" role="status"><Check size={13} />Both files are ready. You can compare them now.</div>}
              </div>
              <button className="primary-button" onClick={runComparison} disabled={!files.A || !files.B || loading} data-testid="button-run-comparison">{loading ? <span className="button-skeleton" /> : <><span>Compare invoices</span><ArrowRight size={16} /></>}</button>
            </div>
          </section>

          {results && <section className="results-section" aria-labelledby="results-heading" data-testid="section-results">
            <div className="results-topline">
              <div className="section-heading results-title"><div className="section-index">02</div><div><h2 id="results-heading" className="display">Review the differences</h2><p>Signals for human review—not a verdict on either set of books.</p></div></div>
              <div className="report-actions">
                <button className="outline-button export-button simple-report-button" onClick={downloadSimpleReport} data-testid="button-download-simple-report"><FileText size={16} /><span>Download Simple Report</span></button>
                <button className="outline-button export-button" onClick={exportReport} disabled={counts.flaggedRows === 0} data-testid="button-export-report"><FileDown size={16} /><span>Export Review CSV</span></button>
                <button className="outline-button export-button" onClick={() => saveHistoryEntry('Invoice', activeFiles.map((file) => file.fileName), { uniqueIssues: counts.uniqueIssues, affectedRows: counts.affectedSourceRows, matched: counts.matched, amountDifferences: counts.amountDifferences, customerNameDifferences: counts.customerNameDifferences, missing: counts.missingRecords, duplicates: counts.duplicateInvoices, needsReview: counts.needsReview })}><FileCheck2 size={16} /><span>Save to History</span></button>
              </div>
            </div>
            <div className="summary-overview">
              <div className="overview-stat">
                <span className="summary-label">UNIQUE INVOICE ISSUES</span>
                <strong data-testid="value-unique-issues">{counts.uniqueIssues}</strong>
                <span className="summary-foot">distinct invoice numbers flagged</span>
              </div>
              <div className="overview-stat">
                <span className="summary-label">AFFECTED SOURCE ROWS</span>
                <strong data-testid="value-affected-source-rows">{counts.affectedSourceRows}</strong>
                <span className="summary-foot">individual rows across all uploaded files</span>
              </div>
              <div className="overview-note"><FileCheck2 size={18} /><span>Each invoice issue is counted once. Category counts may overlap when an invoice has more than one difference. Customer-name differences and duplicates need human review.</span></div>
            </div>
            <div className="summary-strip" data-testid="summary-category-counts">
              <div className="summary-item"><span className="summary-label"><CheckCircle2 size={14} /> SUCCESSFULLY MATCHED</span><strong data-testid="value-matched-count">{counts.matched}</strong><span className="summary-foot">invoice number, amount, and customer name agree</span></div>
              <div className="summary-item summary-attention"><span className="summary-label"><CircleAlert size={14} /> AMOUNT DIFFERENCES</span><strong data-testid="value-amount-differences-count">{counts.amountDifferences}</strong><span className="summary-foot">unique invoices with different amounts</span></div>
              <div className="summary-item summary-attention"><span className="summary-label"><CircleAlert size={14} /> CUSTOMER NAME DIFFERENCES</span><strong data-testid="value-customer-name-differences-count">{counts.customerNameDifferences}</strong><span className="summary-foot">same invoice number, different customer names</span></div>
              <div className="summary-item summary-attention"><span className="summary-label"><CircleAlert size={14} /> MISSING RECORDS</span><strong data-testid="value-missing-records-count">{counts.missingRecords}</strong><span className="summary-foot">not present in every source</span></div>
              <div className="summary-item summary-attention"><span className="summary-label"><CircleAlert size={14} /> DUPLICATE INVOICES</span><strong data-testid="value-duplicate-invoices-count">{counts.duplicateInvoices}</strong><span className="summary-foot">unique numbers repeated in a file</span></div>
              <div className="summary-item summary-attention"><span className="summary-label"><CircleAlert size={14} /> OTHER RECORDS TO REVIEW</span><strong data-testid="value-needs-investigation-count">{counts.needsReview}</strong><span className="summary-foot">could not be compared reliably</span></div>
            </div>
            <div className="results-controls">
              <div className="results-count"><strong>{visibleResults.length}</strong> {visibleResults.length === 1 ? 'row' : 'rows'} <span>shown</span></div>
              <div className="control-group">
                <label className="search-box"><Search size={15} /><input aria-label="Search results" placeholder="Search invoices" value={search} onChange={(event) => setSearch(event.target.value)} data-testid="input-search-results" />{search && <button aria-label="Clear search" onClick={() => setSearch('')} data-testid="button-clear-search"><X size={14} /></button>}</label>
                <label className="filter-wrap"><span className="sr-only">Filter results</span><select value={filter} onChange={(event) => setFilter(event.target.value)} data-testid="select-results-filter"><option>All results</option><option>Flagged for review</option><option>Amount differs</option><option>Customer name differs</option><option>Only in A</option><option>Only in B</option><option>Needs review</option><option>Matched</option></select><ChevronDown size={14} /></label>
              </div>
            </div>
            <div className="table-shell">
              <div className="table-scroll">
                <table className="results-table">
                  <thead><tr><th>INVOICE NUMBER</th><th>CUSTOMER</th><th className="amount-heading">FILE A <small>BUSINESS MGMT.</small></th><th className="amount-heading">FILE B <small>ACCOUNTING</small></th><th>REVIEW SIGNAL</th><th>WHY IT’S FLAGGED</th></tr></thead>
                  <tbody>
                    {visibleResults.map((row) => <tr key={row.id} data-testid={`row-result-${row.id}`}>
                       <td><span className="invoice-id mono">{row.number || 'No invoice number'}</span><span className="source-row-context">{(row.sourceRecords ?? []).map((source) => `${source.sourceFileName}: row ${source.record.sourceIndex}`).join(' · ')}</span></td>
                       <td>{row.customerNameDifferent && row.sourceRecords?.length
                         ? <span className="customer-name customer-name-compare">{row.sourceRecords.map((source) => <span key={source.sourceId}>{source.record.customer}</span>)}</span>
                         : <span className="customer-name">{row.customer}</span>}
                         {row.sourceRecords?.length ? <span className="date-context">Dates shown as context · {row.sourceRecords.map((source) => `${source.sourceFileName}: ${source.record.date || '—'}`).join(' · ')}</span> : null}</td>
                       {activeFiles.map((file, index) => {
                         const sourceId = file.id || `file-${index + 1}`;
                         const record = row.sourceRecords?.find((source) => source.sourceId === sourceId)?.record ?? (index === 0 ? row.a : index === 1 ? row.b : undefined);
                         return <td className="money-cell mono" key={sourceId}>{amountCell(record ?? null)}</td>;
                       })}
                      <td><StatusPill type={row.type} id={row.id} /></td>
                       <td className="explanation-cell">
                         <div className="comparison-checks" data-testid={`comparison-checks-${row.id}`}>
                           <span><strong>Invoice number:</strong> {row.comparison.invoiceNumber}</span>
                           <span><strong>Amount:</strong> {row.comparison.amount}</span>
                           <span><strong>Customer name:</strong> {row.comparison.customerName}</span>
                         </div>
                         {explanationWithoutComparisonSummary(row.explanation)}
                       </td>
                    </tr>)}
                    {visibleResults.length === 0 && <tr><td colSpan={4 + activeFiles.length}><div className="empty-results"><div className="empty-icon"><Search size={18} /></div><strong>{results.length ? 'No rows match this view' : 'No review items'}</strong><span>{results.length ? 'Try another search or filter.' : 'Every invoice number, amount, and customer name matched.'}</span></div></td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="results-footnote"><div className="footnote-mark"><HelpCircle size={15} /></div><p><strong>A flagged row is a prompt to investigate, not proof of an error, loss, or fraud.</strong> Invoice number identifies a potential pair; Reconciliation then compares amounts and customer names. Dates are not compared. Duplicate numbers and incomplete records stay visible for review.</p></div>
          </section>}

          {!results && <section className="method-section">
            <div className="method-heading"><div className="method-heading-icon"><Fingerprint size={18} /></div><div><h2 className="display">A careful comparison, by design</h2><p>Simple rules you can inspect before you begin.</p></div></div>
            <div className="method-grid">
              <div className="method-item"><span className="method-number">01</span><div><strong>Find a potential pair by invoice number</strong><p>Trimmed and case-folded. Then compare amount and customer name—no fuzzy matching or guessed identities.</p></div></div>
              <div className="method-item"><span className="method-number">02</span><div><strong>Compare to the cent</strong><p>Amounts are compared as integer cents. Dates remain display context.</p></div></div>
              <div className="method-item"><span className="method-number">03</span><div><strong>Keep the awkward rows</strong><p>Duplicates and incomplete records are retained for human review.</p></div></div>
            </div>
          </section>}
          <section className="upload-section bank-upload-section" aria-labelledby="bank-upload-heading">
            <div className="section-heading">
              <div className="section-index">03</div>
              <div>
                <h2 id="bank-upload-heading" className="display">Bank reconciliation</h2>
                <p>Compare bank transaction exports using their transaction references, amounts and dates.</p>
              </div>
            </div>
            <div className="upload-grid">
              {bankFiles.map((bankFile, index) => {
                const source = String.fromCharCode(65 + index);
                return <div key={`${bankFile.fileName}-${index}`} className="file-card file-card-ready">
                  <div className="file-card-top">
                    <span className={`file-letter file-letter-${index % 2 === 0 ? 'a' : 'b'}`}>{source}</span>
                    <div>
                      <div className="file-source">BANK SOURCE {source}</div>
                      <h3>Bank file {source} <span>Transaction export</span></h3>
                    </div>
                  </div>
                  <div className="drop-zone drop-zone-loaded">
                    <div className="drop-zone-label">
                      <div className="drop-icon loaded-icon"><Check size={18} /></div>
                      <div className="drop-copy">
                        <strong>{bankFile.fileName}</strong>
                        <span>{bankFile.count} transactions · {bankFile.format.toUpperCase()}</span>
                      </div>
                    </div>
                    <button type="button" className="remove-file" onClick={() => {
                      setBankFiles((old) => old.filter((_item, itemIndex) => itemIndex !== index));
                      setBankResults(null);
                    }} aria-label={`Remove bank file ${source}`}><X size={16} /></button>
                  </div>
                </div>;
              })}
              <div className="file-card">
                <input
                  id="bank-file-add"
                  type="file"
                  accept=".ofx,.qbo,.qfx,.mt940,.bai2"
                  className="file-input-hidden"
                  onChange={(event) => {
                    const input = event.currentTarget;
                    void processBankFile(input.files?.[0]).finally(() => { input.value = ''; });
                  }}
                />
                <div className="file-card-top">
                  <span className="file-letter file-letter-a">+</span>
                  <div>
                    <div className="file-source">ADDITIONAL SOURCE</div>
                    <h3>Add bank file <span>Transaction export</span></h3>
                  </div>
                </div>
                <div className="drop-zone">
                  <label htmlFor="bank-file-add" className="drop-zone-label">
                    <div className="drop-icon"><Upload size={17} /></div>
                    <div className="drop-copy">
                      <strong>Add another bank file <span>or <u>browse files</u></span></strong>
                      <span>OFX, QBO, QFX, MT940 or BAI2</span>
                    </div>
                    <div className="drop-arrow"><ArrowRight size={15} /></div>
                  </label>
                </div>
              </div>
            </div>
            {bankErrors && <div className="upload-error" role="alert"><CircleAlert size={15} /><span>{bankErrors}</span></div>}
            <div className="compare-row">
              <div className="compare-guidance">
                <div className="privacy-inline"><LockKeyhole size={14} /><span>Bank files are processed locally in this browser.</span></div>
                {bankFiles.length >= 2 && <div className="upload-next-step" role="status"><Check size={13} />{bankFiles.length} bank files are ready to compare.</div>}
                {bankFiles.length < 2 && <div className="upload-next-step" role="status">Upload at least two bank files to compare.</div>}
              </div>
              <button className="primary-button" onClick={runBankComparison} disabled={bankFiles.length < 2 || bankLoading}>
                {bankLoading ? <span className="button-skeleton" /> : <><span>Compare bank transactions</span><ArrowRight size={16} /></>}
              </button>
            </div>            {bankResults && <div className="results-section" aria-live="polite">
              <div className="results-topline">
                <div className="section-heading results-title">
                  <div><h2 className="display">Bank transaction review</h2><p>Reference-based comparison. Review flagged transactions before making decisions.</p></div>
                </div>
                <div className="report-actions"><button className="outline-button export-button" onClick={exportBankResults} data-testid="button-export-bank-results"><FileDown size={16} /><span>Export Bank Results CSV</span></button><button className="outline-button export-button" onClick={() => saveHistoryEntry('Bank', bankFiles.map((file) => file.fileName), { total: bankResults?.length ?? 0, matched: bankResults?.filter((row) => row.category === 'matched').length ?? 0, amountDifferences: bankResults?.filter((row) => row.category === 'amount-difference').length ?? 0, dateDifferences: bankResults?.filter((row) => row.category === 'date-difference').length ?? 0, missing: bankResults?.filter((row) => row.category === 'missing').length ?? 0, duplicates: bankResults?.filter((row) => row.category === 'duplicate').length ?? 0, needsReview: bankResults?.filter((row) => row.category === 'review').length ?? 0 })}><FileCheck2 size={16} /><span>Save to History</span></button></div>
              </div>
              <div className="results-table-wrap">
                <table className="results-table">
                  <thead>
                    <tr>
                      <th>REFERENCE</th>
                      {bankFiles.map((file, index) => <th key={`${file.fileName}-${index}`}>SOURCE {String.fromCharCode(65 + index)}</th>)}
                      <th>REVIEW SIGNAL</th>
                      <th>EXPLANATION</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bankResults.map((row) => <tr key={row.id}>
                      <td className="mono">{row.reference || 'No reference'}</td>
                      {bankFiles.map((file, index) => {
                        const transaction = row.sources?.[index]?.transaction ?? null;
                        return <td key={`${file.fileName}-${index}`}>
                          {transaction ? `${transaction.date} | ${transaction.amountText}` : "—"}
                        </td>;
                      })}
                      <td>{({ matched: 'Matched', 'amount-difference': 'Amount Difference', 'date-difference': 'Date Difference', missing: 'Missing Transaction', duplicate: 'Duplicate Reference', review: 'Needs Review' }[row.category])}</td>
                      <td className="explanation-cell">{row.explanation}</td>
                    </tr>)}
                    {bankResults.length === 0 && <tr><td colSpan={bankFiles.length + 3}><div className="empty-results"><strong>No transactions to compare</strong></div></td></tr>}
                  </tbody>
                </table>
              </div>              <div className="results-footnote"><div className="footnote-mark"><HelpCircle size={15} /></div><p><strong>Matching uses exact transaction references.</strong> Transactions without references and ambiguous records require human review. This first version does not infer matches from descriptions.</p></div>
            </div>}
          </section>

          <section className="results-section history-section" aria-labelledby="history-heading">
            <div className="section-heading results-title">
              <div><h2 id="history-heading" className="display">Reconciliation history</h2><p>Saved summaries on this browser only. Uploaded financial records are not stored.</p></div>
            </div>
            {history.length === 0 ? <p className="summary-foot">No saved comparisons yet.</p> : <div className="additional-file-list">
              {history.map((entry) => <div className="additional-file-item" key={entry.id}>
                <FileCheck2 size={18} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{entry.type} reconciliation</strong>
                  <div className="summary-foot">{new Date(entry.createdAt).toLocaleString()}</div>
                  <div className="summary-foot">{entry.fileNames.join(' · ')}</div>
                  <div className="summary-foot">{Object.entries(entry.summary).map(([key, value]) => `${key}: ${value}`).join(' · ')}</div>
                </div>
                <button type="button" className="outline-button export-button" disabled={!(entry.type === 'Invoice' ? entry.invoiceFiles && entry.invoiceResults : entry.bankFiles && entry.bankResults)} onClick={() => reopenHistoryEntry(entry)}><span>Reopen</span></button>
      <button type="button" className="remove-file" onClick={() => deleteHistoryEntry(entry.id)} aria-label="Delete saved reconciliation"><X size={16} /></button>
              </div>)}
            </div>}
          </section>          <footer className="page-footer"><span><LockKeyhole size={13} /> Browser-only processing</span><span>Reconciliation helps you find what to inspect. It does not determine what is correct.</span></footer>
        </div>
      </main>
    </div>
  );
}

function StatusPill({ type, id }: { type: ResultType; id: string }) {
  const className = type === 'Matched' ? 'status-matched' : type === 'Needs review' ? 'status-needs-review' : 'status-difference';
  return <span className={`status-pill ${className}`} data-testid={`status-result-${type.toLowerCase().replaceAll(' ', '-')}-${id}`}><span className="status-dot" />{type}</span>;
}

export default App;
