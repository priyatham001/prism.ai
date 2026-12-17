/**
 * Prompt ID: PRISM-PROMPT-ANTIGRAVITY-001
 * Standalone Report Export Utility (.md via Blob + .pdf via window.print)
 * Works standalone with any review report or demo findings without editing existing Review pages.
 */

export interface ExportableFinding {
  id?: string;
  agent: string;
  severity: string;
  confidence?: number;
  title: string;
  file: string;
  line?: number;
  lineStart?: number;
  lineEnd?: number;
  evidence: string;
  explanation?: string;
  fix?: string;
  suggestedFix?: string;
  humanDecision?: string;
  reviewerNotes?: string;
}

export interface ExportableReportInput {
  title: string;
  sourceLabel?: string;
  generatedAt?: string;
  findings: ExportableFinding[];
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatLineRange(f: ExportableFinding): string {
  const start = f.lineStart ?? f.line ?? 1;
  const end = f.lineEnd ?? start;
  return end > start ? `${start}-${end}` : `${start}`;
}

export function buildReviewReportMarkdown(report: ExportableReportInput): string {
  const timestamp = report.generatedAt || new Date().toISOString();
  const sevCounts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of report.findings) {
    const key = String(f.severity || '').toLowerCase() as keyof typeof sevCounts;
    if (key in sevCounts) sevCounts[key] += 1;
  }

  const lines: string[] = [
    `# PRISM AI — Multi-Agent Code Review Report`,
    '',
    `- **Report:** ${report.title}`,
    report.sourceLabel ? `- **Source:** ${report.sourceLabel}` : '',
    `- **Generated At:** ${timestamp}`,
    `- **Total Findings:** ${report.findings.length} (Critical: ${sevCounts.critical}, High: ${sevCounts.high}, Medium: ${sevCounts.medium}, Low: ${sevCounts.low})`,
    '',
    '---',
    '',
  ].filter((x) => x !== '');

  if (report.findings.length === 0) {
    lines.push('No findings were reported for the inspected files.');
    return lines.join('\n');
  }

  report.findings.forEach((f, idx) => {
    const conf =
      typeof f.confidence === 'number'
        ? `${Math.round(f.confidence <= 1 ? f.confidence * 100 : f.confidence)}%`
        : 'N/A';
    const fixText = f.suggestedFix || f.fix || 'Review and refactor cleanly.';
    lines.push(
      `### ${idx + 1}. [${String(f.severity).toUpperCase()}] ${f.title}`,
      `- **Agent:** ${f.agent} | **Location:** \`${f.file}:${formatLineRange(f)}\` | **Confidence:** ${conf}`,
      f.humanDecision ? `- **Human Decision:** ${f.humanDecision}` : '',
      f.reviewerNotes ? `- **Reviewer Note:** ${f.reviewerNotes}` : '',
      '',
      '**Evidence:**',
      '```',
      f.evidence,
      '```',
      f.explanation ? `\n**Explanation:** ${f.explanation}` : '',
      `**Suggested Fix:** ${fixText}`,
      '',
    );
  });

  return lines.filter((line) => line !== '').join('\n');
}

export function downloadReportAsMarkdown(
  report: ExportableReportInput,
  filename = 'prism-ai-code-review-report.md',
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('Markdown download requires a browser environment.');
  }
  const markdown = buildReviewReportMarkdown(report);
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename.endsWith('.md') ? filename : `${filename}.md`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Renders a clean print-ready document and invokes browser `window.print()` so
 * users can Save as PDF reliably without touching external PDF dependencies.
 */
export function downloadReportAsPdf(report: ExportableReportInput): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('PDF print export requires a browser environment.');
  }

  const timestamp = report.generatedAt || new Date().toISOString();
  const rowsHtml = report.findings
    .map((f, idx) => {
      const fixText = f.suggestedFix || f.fix || 'Review and refactor cleanly.';
      return `
        <article style="border:1px solid #d4d4d8;border-radius:10px;padding:12px 14px;margin-bottom:12px;page-break-inside:avoid;">
          <div style="font-size:11px;color:#52525b;text-transform:uppercase;font-weight:700;">
            ${idx + 1}. ${escapeHtml(f.severity)} · ${escapeHtml(f.agent)} · ${escapeHtml(f.file)}:${escapeHtml(formatLineRange(f))}
          </div>
          <h3 style="margin:6px 0 6px;font-size:14px;color:#09090b;">${escapeHtml(f.title)}</h3>
          <pre style="background:#f4f4f5;padding:8px;border-radius:6px;font-size:11px;overflow:auto;white-space:pre-wrap;">${escapeHtml(f.evidence)}</pre>
          ${f.explanation ? `<p style="font-size:12px;color:#27272a;margin:6px 0;">${escapeHtml(f.explanation)}</p>` : ''}
          <p style="font-size:12px;color:#065f46;margin:6px 0 0;"><strong>Fix:</strong> ${escapeHtml(fixText)}</p>
        </article>
      `;
    })
    .join('');

  const printableHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(report.title)} — PRISM AI</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #18181b; margin: 28px; }
    h1 { font-size: 20px; margin: 0 0 6px; }
    .meta { font-size: 12px; color: #52525b; margin-bottom: 18px; }
    @media print { body { margin: 16px; } }
  </style>
</head>
<body>
  <h1>PRISM AI — Multi-Agent Code Review Report</h1>
  <div class="meta">
    ${escapeHtml(report.title)} · Generated ${escapeHtml(timestamp)} · Findings: ${report.findings.length}
  </div>
  ${rowsHtml || '<p>No findings reported.</p>'}
</body>
</html>`;

  const printWin = window.open('', '_blank', 'width=900,height=700');
  if (printWin) {
    printWin.document.open();
    printWin.document.write(printableHtml);
    printWin.document.close();
    printWin.focus();
    printWin.print();
    return;
  }

  // Fallback when popups are blocked: trigger print directly on current page
  window.print();
}
