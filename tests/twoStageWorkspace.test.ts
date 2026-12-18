import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToString } from 'react-dom/server';
import {
  AnalysisDashboardDrawer,
  INITIAL_PRESENTATION_DURATION_MS,
} from '../src/modules/studio/AnalysisDashboardDrawer';
import { CodeEditorPane } from '../src/modules/studio/CodeEditorPane';
import { FileExplorerTree } from '../src/modules/studio/FileExplorerTree';
import { FindingsRepairPanel } from '../src/modules/studio/FindingsRepairPanel';
import { computeRepairDashboardMetrics } from '../src/modules/studio/repairUtils';
import type { EndgameVisualSession } from '../src/modules/studio/uploadMetadata';
import type { CodeFinding, CodeProjectFile, CodeReviewReport } from '../src/types/contracts';

function makeSampleFiles(count = 4): CodeProjectFile[] {
  const base: CodeProjectFile[] = [
    {
      path: 'src/auth/login.ts',
      name: 'login.ts',
      language: 'typescript',
      size: 180,
      content:
        "import { queryDb } from '../db/client';\nexport async function login(user: string) {\n  return queryDb(`SELECT * FROM users WHERE name = '${user}'`);\n}\n",
    },
    {
      path: 'src/db/client.ts',
      name: 'client.ts',
      language: 'typescript',
      size: 110,
      content: "export async function queryDb(sql: string) {\n  return { sql };\n}\n",
    },
    {
      path: 'src/utils/cache.ts',
      name: 'cache.ts',
      language: 'typescript',
      size: 95,
      content: 'export function slowLoop(items: string[]) {\n  return items.map((i) => i.trim());\n}\n',
    },
    {
      path: 'README.md',
      name: 'README.md',
      language: 'markdown',
      size: 40,
      content: '# Sample Repo\n',
    },
  ];
  if (count <= base.length) return base.slice(0, count);
  const extra: CodeProjectFile[] = [...base];
  for (let i = base.length; i < count; i += 1) {
    const dir = `src/mod${Math.floor(i / 10)}`;
    extra.push({
      path: `${dir}/file_${i}.ts`,
      name: `file_${i}.ts`,
      language: 'typescript',
      size: 42,
      content: `export const val${i} = ${i};\n`,
    });
  }
  return extra;
}

const sampleFindings: CodeFinding[] = [
  {
    id: 'f-sec-1',
    agent: 'security',
    severity: 'critical',
    title: 'SQL injection via template literal interpolation',
    description: 'User input is interpolated directly into SQL query.',
    explanation: 'Unsanitized `user` argument allows arbitrary SQL query manipulation.',
    impact: 'Attackers can read or tamper with database tables.',
    recommendation: 'Use parameterized query placeholders instead of template interpolation.',
    filePath: 'src/auth/login.ts',
    startLine: 3,
    endLine: 3,
    snippet: "return queryDb(`SELECT * FROM users WHERE name = '${user}'`);",
    evidence: "return queryDb(`SELECT * FROM users WHERE name = '${user}'`);",
    category: 'Injection',
    ruleId: 'SEC-SQLI-01',
    tool: 'PRISM Security Static',
    confidence: 'high',
    confidenceScore: 0.94,
  },
  {
    id: 'f-perf-1',
    agent: 'performance',
    severity: 'medium',
    title: 'Repeated array allocation in hot path',
    description: 'Trimming strings creates intermediate allocations.',
    explanation: 'Allocates a fresh array on every call.',
    recommendation: 'Reuse normalized entries where possible.',
    filePath: 'src/utils/cache.ts',
    startLine: 2,
    endLine: 2,
    snippet: 'return items.map((i) => i.trim());',
    category: 'Performance',
    ruleId: 'PERF-ALLOC-02',
    tool: 'PRISM Performance Analyzer',
    confidence: 'medium',
    confidenceScore: 0.72,
  },
];

function makeSampleReport(files: CodeProjectFile[]): CodeReviewReport {
  return {
    scanId: 'scan-test-1',
    analyzedAt: new Date().toISOString(),
    sourceLabel: 'acme/demo-repo',
    filesScanned: files.length,
    changedFilesPrioritized: 0,
    cacheHits: 0,
    duplicatesRemoved: 0,
    coordinatorNote: 'Consolidated 2 verified findings.',
    dependencyAdvisories: [],
    dependencyCheckStatus: 'checked',
    durationMs: 1240,
    summaryCounts: { critical: 1, high: 0, medium: 1, low: 0 },
    byAgent: { security: 1, performance: 1, quality: 0, dependencies: 0 },
    findings: sampleFindings,
    agentStatuses: [
      {
        agent: 'security',
        status: 'completed',
        lifecycleState: 'completed',
        provider: 'static',
        model: 'prism-static',
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        durationMs: 420,
        findingsCount: 1,
        filesInspected: ['src/auth/login.ts'],
      },
      {
        agent: 'performance',
        status: 'completed',
        lifecycleState: 'completed',
        provider: 'static',
        model: 'prism-static',
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        durationMs: 390,
        findingsCount: 1,
        filesInspected: ['src/utils/cache.ts'],
      },
      {
        agent: 'quality',
        status: 'completed',
        lifecycleState: 'completed',
        provider: 'static',
        model: 'prism-static',
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        durationMs: 310,
        findingsCount: 0,
        filesInspected: ['src/db/client.ts'],
      },
    ],
    coordinatorStatus: {
      agent: 'coordinator',
      status: 'completed',
      lifecycleState: 'completed',
      provider: 'static',
      model: 'prism-static',
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      durationMs: 120,
      findingsCount: 2,
      completionSummary: 'Consolidated 2 verified findings.',
    },
  };
}

test('Stage 1 AI Analysis Dashboard enforces exact 5500ms constant and renders repo + 4 agents across states', () => {
  assert.equal(INITIAL_PRESENTATION_DURATION_MS, 5500);

  const files = makeSampleFiles(4);
  const runningSession: EndgameVisualSession = {
    operationId: 'op-run-1',
    active: false,
    uploadKind: 'github',
    objectTitle: 'acme/demo-repo',
    objectSubtitle: 'Branch main · 4 files',
    branchName: 'main',
    previewFileNames: files.map((f) => f.path),
    files,
    stagePhase: 'analyzing',
    activeAgents: ['security', 'performance'],
    completedAgents: {
      quality: { status: 'completed', durationMs: 220, findingsCount: 0 },
    },
    agentDetails: {
      security: { lifecycleState: 'investigating_context', findingsCount: 1, filesInspected: ['src/auth/login.ts'] },
      performance: { lifecycleState: 'analyzing', findingsCount: 0 },
      quality: { lifecycleState: 'completed', findingsCount: 0, durationMs: 220 },
    },
    liveFindings: [sampleFindings[0]],
    finalReport: null,
    errorMessage: null,
    events: [
      {
        id: 'ev-1',
        timestamp: new Date().toISOString(),
        label: 'Security Agent analyzing',
        detail: '1 finding detected',
        agent: 'security',
        tone: 'running',
      },
    ],
  };

  const compactHtml = renderToString(
    React.createElement(AnalysisDashboardDrawer, {
      sourceLabel: 'acme/demo-repo',
      githubMeta: {
        owner: 'acme',
        repo: 'demo-repo',
        branch: 'main',
        sourceUrl: 'https://github.com/acme/demo-repo',
        totalFilesFound: 4,
        importedFilesCount: 4,
        changedFilesCount: 0,
        truncated: false,
      },
      files,
      languageSummary: [
        { language: 'typescript', fileCount: 3, findingCount: 1 },
        { language: 'markdown', fileCount: 1, findingCount: 0 },
      ],
      analyzing: true,
      report: null,
      visualSession: runningSession,
      analysisError: null,
      presentationKey: 'op-run-1',
      selectedAgentId: null,
      onSelectAgent: () => {},
      metricsTotalUnresolved: 0,
      unresolvedCounts: { critical: 0, high: 0, medium: 0, low: 0 },
      verifiedFixedCount: 0,
    }),
  ).replace(/<!--[\s\S]*?-->/g, '');

  assert.match(compactHtml, /PRISM AI ANALYSIS/);
  assert.match(compactHtml, /acme\/demo-repo/);
  assert.match(compactHtml, /1\/4 AGENTS/);
  assert.match(compactHtml, /1 FINDINGS/);
  assert.match(compactHtml, /Running/);

  // Cancelled state renders cleanly without fabricating completion
  const cancelledHtml = renderToString(
    React.createElement(AnalysisDashboardDrawer, {
      sourceLabel: 'acme/demo-repo',
      githubMeta: null,
      files,
      languageSummary: [{ language: 'typescript', fileCount: 3, findingCount: 0 }],
      analyzing: false,
      report: null,
      visualSession: { ...runningSession, stagePhase: 'cancelled', activeAgents: [] },
      analysisError: null,
      presentationKey: null,
      selectedAgentId: null,
      onSelectAgent: () => {},
      metricsTotalUnresolved: 0,
      unresolvedCounts: { critical: 0, high: 0, medium: 0, low: 0 },
      verifiedFixedCount: 0,
    }),
  ).replace(/<!--[\s\S]*?-->/g, '');
  assert.match(cancelledHtml, /Cancelled/);
});

test('FileExplorerTree virtualizes large repositories (> 100 rows) cleanly and supports search/filter', () => {
  const largeFiles = makeSampleFiles(140);
  const html = renderToString(
    React.createElement(FileExplorerTree, {
      files: largeFiles,
      activeFilePath: 'src/auth/login.ts',
      findings: sampleFindings,
      onSelectFile: () => {},
      fillHeight: true,
    }),
  ).replace(/<!--[\s\S]*?-->/g, '');
  assert.match(html, /Filter files/);
  assert.match(html, /login\.ts/);
  // Virtualization pads bottom instead of rendering all 140+ rows at once
  assert.match(html, /padding-bottom:/);
});

test('FindingsRepairPanel streams live findings with severity quick filters and renders enriched details', () => {
  const files = makeSampleFiles(4);
  const metrics = computeRepairDashboardMetrics(null, {}, new Set(), files);

  const streamingHtml = renderToString(
    React.createElement(FindingsRepairPanel, {
      files,
      projectEdges: [{ fromPath: 'src/auth/login.ts', toPath: 'src/db/client.ts', label: '../db/client' }],
      repairedFilePaths: new Set<string>(),
      report: null,
      analyzing: true,
      analysisError: null,
      visualStagePhase: 'analyzing',
      liveStream: {
        activeAgents: ['security'],
        completedAgents: {},
        liveFindings: [sampleFindings[0]],
      },
      severityFilter: 'all',
      onSeverityFilterChange: () => {},
      agentFilter: 'all',
      onAgentFilterChange: () => {},
      selectedFinding: sampleFindings[0],
      onSelectFinding: () => {},
      decisions: {},
      onSetDecision: () => {},
      fixLedger: {},
      generatingFixId: null,
      fixError: null,
      repairBatchProgress: null,
      metrics,
      githubMeta: null,
      onRequestFix: () => {},
      onConfirmApplyFix: () => {},
      onAskAiAboutFinding: () => {},
    }),
  ).replace(/<!--[\s\S]*?-->/g, '');

  assert.match(streamingHtml, /Findings &amp; AI Repair/);
  assert.match(streamingHtml, /Background analysis running/);
  assert.match(streamingHtml, /All \(1\)/);
  assert.match(streamingHtml, /Critical \(1\)/);
  assert.match(streamingHtml, /Why Issue Exists/);
  assert.match(streamingHtml, /Related Files/);
  assert.match(streamingHtml, /src\/db\/client\.ts/);
  assert.match(streamingHtml, /Suggested Correction/);
  assert.match(streamingHtml, /View Code/);
  assert.match(streamingHtml, /Generate Fix/);
});

test('FindingsRepairPanel collapses Coordinator Assessment and Finding cards by default and bounds large lists', () => {
  const files = makeSampleFiles(4);
  const baseReport = makeSampleReport(files);
  const reportWithCoordinator: CodeReviewReport = {
    ...baseReport,
    coordinatorAssessment: {
      overallRisk: 'critical',
      summary: 'Coordinator narrative should stay hidden until expanded.',
      topPriorities: ['Fix SQL injection first'],
      strengths: ['Parameterized DB client exists'],
      conflictsResolved: 2,
      crossAgentVerifications: 4,
      collaborationsExecuted: 1,
    },
  };
  const metrics = computeRepairDashboardMetrics(reportWithCoordinator, {}, new Set(), files);

  const collapsedHtml = renderToString(
    React.createElement(FindingsRepairPanel, {
      files,
      projectEdges: [],
      repairedFilePaths: new Set<string>(),
      report: reportWithCoordinator,
      analyzing: false,
      analysisError: null,
      liveStream: null,
      severityFilter: 'all',
      onSeverityFilterChange: () => {},
      agentFilter: 'all',
      onAgentFilterChange: () => {},
      selectedFinding: null,
      onSelectFinding: () => {},
      decisions: {},
      onSetDecision: () => {},
      fixLedger: {},
      generatingFixId: null,
      fixError: null,
      repairBatchProgress: null,
      metrics,
      githubMeta: null,
      onRequestFix: () => {},
      onConfirmApplyFix: () => {},
      onAskAiAboutFinding: () => {},
    }),
  ).replace(/<!--[\s\S]*?-->/g, '');

  assert.match(collapsedHtml, /data-testid="findings-severity-summary"/);
  assert.match(collapsedHtml, /data-testid="repair-lifecycle-summary"/);
  assert.match(collapsedHtml, /Approved:/);
  assert.match(collapsedHtml, /Applied:/);
  assert.match(collapsedHtml, /Verified:/);
  assert.match(collapsedHtml, /data-testid="toggle-coordinator-assessment"/);
  assert.match(collapsedHtml, /View assessment/);
  assert.doesNotMatch(collapsedHtml, /data-testid="consolidated-agent-report"/);
  assert.doesNotMatch(collapsedHtml, /Coordinator narrative should stay hidden until expanded\./);
  assert.match(collapsedHtml, /View Details/);
  assert.doesNotMatch(collapsedHtml, /Why Issue Exists/);

  // Bounded large-list rendering (> 60 findings)
  const manyFindings: CodeFinding[] = Array.from({ length: 75 }, (_, i) => ({
    ...sampleFindings[0],
    id: `f-bulk-${i}`,
    title: `Bulk finding #${i}`,
    startLine: (i % 3) + 1,
    endLine: (i % 3) + 1,
  }));
  const largeReport: CodeReviewReport = {
    ...baseReport,
    findings: manyFindings,
  };
  const largeMetrics = computeRepairDashboardMetrics(largeReport, {}, new Set(), files);
  const largeHtml = renderToString(
    React.createElement(FindingsRepairPanel, {
      files,
      projectEdges: [],
      repairedFilePaths: new Set<string>(),
      report: largeReport,
      analyzing: false,
      analysisError: null,
      liveStream: null,
      severityFilter: 'all',
      onSeverityFilterChange: () => {},
      agentFilter: 'all',
      onAgentFilterChange: () => {},
      selectedFinding: null,
      onSelectFinding: () => {},
      decisions: {},
      onSetDecision: () => {},
      fixLedger: {},
      generatingFixId: null,
      fixError: null,
      repairBatchProgress: null,
      metrics: largeMetrics,
      githubMeta: null,
      onRequestFix: () => {},
      onConfirmApplyFix: () => {},
      onAskAiAboutFinding: () => {},
    }),
  ).replace(/<!--[\s\S]*?-->/g, '');

  assert.match(largeHtml, /Showing 60 of 75 findings/);
  assert.match(largeHtml, /data-testid="load-more-findings"/);
});

test('CodeEditorPane renders Stage 2 three-panel IDE workspace (Project Structure, Code Editor, Findings & AI Repair)', () => {
  const files = makeSampleFiles(4);
  const report = makeSampleReport(files);

  const html = renderToString(
    React.createElement(CodeEditorPane, {
      sourceLabel: 'acme/demo-repo',
      githubMeta: {
        owner: 'acme',
        repo: 'demo-repo',
        branch: 'main',
        sourceUrl: 'https://github.com/acme/demo-repo',
        totalFilesFound: 4,
        importedFilesCount: 4,
        changedFilesCount: 0,
        truncated: false,
      },
      files,
      originalFiles: files,
      openTabs: ['src/auth/login.ts', 'src/db/client.ts'],
      activeFilePath: 'src/auth/login.ts',
      highlightLine: 3,
      selectedFinding: sampleFindings[0],
      report,
      analyzing: false,
      analysisError: null,
      fixPreview: null,
      generatingFixId: null,
      fixError: null,
      onSelectTab: () => {},
      onCloseTab: () => {},
      onUpdateFileContent: () => {},
      onTriggerImport: () => {},
      onRunCodeReview: () => {},
      onSelectFinding: () => {},
      onRequestFix: () => {},
      onConfirmApplyFix: () => {},
      onDiscardFix: () => {},
      onAskAiAboutFinding: () => {},
    }),
  );

  assert.match(html, /data-testid="analysis-compact-bar"/);
  assert.match(html, /data-testid="stage2-ide-workspace"/);
  assert.match(html, /data-testid="ide-left-structure-panel"/);
  assert.match(html, /data-testid="ide-center-editor-panel"/);
  assert.match(html, /data-testid="ide-right-findings-panel"/);
  assert.match(html, /data-testid="mobile-tab-files"/);
  assert.match(html, /data-testid="mobile-tab-code"/);
  assert.match(html, /data-testid="mobile-tab-findings"/);
});

test('AgentDetailModal renders Coordinator consolidation breakdown and FindingsRepairPanel renders language intel & root-cause links', async () => {
  const { AgentDetailModal } = await import('../src/modules/studio/AgentDetailModal');
  const { FileConstellationPanel } = await import('../src/modules/studio/ProjectUploadVisuals');

  const files = makeSampleFiles(4);
  const report: CodeReviewReport = {
    ...makeSampleReport(files),
    duplicatesRemoved: 3,
    dismissedFindingsCount: 2,
    executionMetadata: {
      executionSource: 'n8n',
      n8nConfigured: true,
      executionId: 'n8n_test_1',
    },
    languageReport: {
      detectedLanguages: ['typescript', 'markdown'],
      filesAnalyzedByLanguage: { typescript: 3, markdown: 1 },
      analyzersExecuted: ['PRISM Static Analyzer'],
      skippedFiles: [{ path: '../evil.ts', reason: 'invalid_path' }],
      unsupportedExtensions: ['.png'],
      analyzerFailures: [],
    },
    rootCauseGroups: [
      {
        id: 'rcg_test',
        rootCause: 'sql_injection',
        title: 'SQL injection via interpolation',
        severity: 'critical',
        category: 'Injection',
        affectedFiles: ['src/auth/login.ts', 'src/db/client.ts'],
        findingIds: ['f-sec-1', 'f-sec-2'],
        primaryFindingId: 'f-sec-1',
        recommendation: 'Use parameterized SQL queries.',
      },
    ],
    findings: [
      { ...sampleFindings[0], rootCauseGroupId: 'rcg_test', rootCauseTitle: 'SQL injection via interpolation' },
      {
        ...sampleFindings[0],
        id: 'f-sec-2',
        filePath: 'src/db/client.ts',
        startLine: 1,
        endLine: 1,
        rootCauseGroupId: 'rcg_test',
        rootCauseTitle: 'SQL injection via interpolation',
      },
    ],
  };

  const coordHtml = renderToString(
    React.createElement(AgentDetailModal, {
      agentId: 'coordinator',
      analyzing: false,
      report,
      visualSession: null,
      onClose: () => {},
      onOpenFile: () => {},
      onSelectFinding: () => {},
    }),
  ).replace(/<!--[\s\S]*?-->/g, '');

  assert.match(coordHtml, /Coordinator Consolidation Breakdown/);
  assert.match(coordHtml, /Duplicates Removed/);
  assert.match(coordHtml, /Dismissed Low-Signal/);
  assert.match(coordHtml, /n8n Multi-Agent Workflow/);

  const panelHtml = renderToString(
    React.createElement(FindingsRepairPanel, {
      files,
      projectEdges: [{ fromPath: 'src/auth/login.ts', toPath: 'src/db/client.ts', label: '../db/client' }],
      repairedFilePaths: new Set<string>(),
      report,
      analyzing: false,
      analysisError: null,
      liveStream: null,
      severityFilter: 'all',
      onSeverityFilterChange: () => {},
      agentFilter: 'all',
      onAgentFilterChange: () => {},
      selectedFinding: report.findings[0],
      onSelectFinding: () => {},
      decisions: {},
      onSetDecision: () => {},
      fixLedger: {},
      generatingFixId: null,
      fixError: null,
      repairBatchProgress: null,
      metrics: computeRepairDashboardMetrics(report, {}, new Set(), files),
      githubMeta: null,
      onRequestFix: () => {},
      onConfirmApplyFix: () => {},
      onAskAiAboutFinding: () => {},
    }),
  ).replace(/<!--[\s\S]*?-->/g, '');

  assert.match(panelHtml, /data-testid="language-intel-toggle"/);
  assert.match(panelHtml, /1 skipped/);
  assert.match(panelHtml, /Root-Cause Group \(2 related occurrences\)/);

  const graphHtml = renderToString(
    React.createElement(FileConstellationPanel, {
      sourceLabel: 'acme/demo-repo',
      files,
      edges: [{ fromPath: 'src/auth/login.ts', toPath: 'src/db/client.ts', label: '../db/client' }],
      activeFilePath: 'src/auth/login.ts',
      analyzing: false,
      report,
      onSelectFile: () => {},
    }),
  ).replace(/<!--[\s\S]*?-->/g, '');

  assert.match(graphHtml, /Repository Dependency Graph \(1 indexed edges\)/);
  assert.match(graphHtml, /login\.ts/);
  assert.match(graphHtml, /client\.ts/);
});

test('buildRepairedProjectZipBytes strips unsafe traversal paths and preserves legitimate dotted filenames', async () => {
  const { buildRepairedProjectZipBytes, extractFilesFromZipDetailed } = await import(
    '../src/modules/studio/ImportModals'
  );
  const { strToU8, unzipSync, zipSync } = await import('fflate');

  const safeBytes = buildRepairedProjectZipBytes([
    { path: '../etc/passwd', name: 'passwd', content: 'bad', language: 'text', size: 3 },
    { path: 'src/file..v2.ts', name: 'file..v2.ts', content: 'export const ok = 1;\n', language: 'typescript', size: 20 },
  ]);
  const unzipped = unzipSync(safeBytes);
  assert.equal(unzipped['../etc/passwd'], undefined);
  assert.ok(unzipped['src/file..v2.ts']);

  const maliciousZip = zipSync({
    '../escape.ts': strToU8('console.log(1);'),
    'src/app.ts': strToU8('export const x = 42;\n'),
  });
  const mockFile = {
    name: 'test.zip',
    size: maliciousZip.byteLength,
    arrayBuffer: async () =>
      maliciousZip.buffer.slice(
        maliciousZip.byteOffset,
        maliciousZip.byteOffset + maliciousZip.byteLength,
      ),
  } as unknown as File;

  const extracted = await extractFilesFromZipDetailed(mockFile);
  assert.equal(extracted.files.length, 1);
  assert.equal(extracted.files[0].path, 'src/app.ts');
  assert.ok(extracted.skipped.some((s) => s.path === '../escape.ts'));
});

