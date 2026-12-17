import path from 'node:path';
import { unzipSync } from 'fflate';
import {
  AiServiceError,
  PRISM_AI_MODEL,
  getConfiguredApiKey,
  getGenAiClient,
  mapProviderError,
} from './aiService.ts';
import { ImportValidationError } from './zipImportService.ts';
import type {
  AnalyzedDocKind,
  AnalyzedDocSection,
  DocumentAnalysisResult,
} from '../src/types/contracts.ts';

const MAX_DOC_BYTES = 10 * 1024 * 1024; // 10 MB cap per uploaded document
const MAX_ZIP_ENTRIES = 1200;

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const n = Number.parseInt(dec, 10);
      return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : '';
    });
}

function stripXmlTags(xml: string, paragraphCloseTag?: RegExp): string {
  const withBreaks = paragraphCloseTag ? xml.replace(paragraphCloseTag, '\n') : xml;
  return decodeXmlEntities(withBreaks.replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function safeUnzipOfficeArchive(buffer: Buffer): Record<string, Uint8Array> {
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new ImportValidationError('Invalid Office OpenXML archive header.');
  }
  const unzipped = unzipSync(new Uint8Array(buffer));
  const entries = Object.keys(unzipped);
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new ImportValidationError('Archive contains too many internal XML entries.');
  }
  return unzipped;
}

function extractWordSections(buffer: Buffer): AnalyzedDocSection[] {
  const files = safeUnzipOfficeArchive(buffer);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const sections: AnalyzedDocSection[] = [];

  const mainDoc = files['word/document.xml'];
  if (mainDoc) {
    const text = stripXmlTags(decoder.decode(mainDoc), /<\/w:(?:p|tr)>/g);
    if (text) sections.push({ title: 'Document Body', content: text });
  }

  for (const key of Object.keys(files).sort()) {
    if (/^word\/(?:header|footer)\d*\.xml$/i.test(key)) {
      const partText = stripXmlTags(decoder.decode(files[key]), /<\/w:p>/g);
      if (partText) {
        sections.push({
          title: key.replace(/^word\//, '').replace(/\.xml$/i, ''),
          content: partText,
        });
      }
    }
  }

  if (sections.length === 0) {
    throw new ImportValidationError('No readable text content found in Word (.docx) document.');
  }
  return sections;
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+$/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

function extractExcelSections(buffer: Buffer): AnalyzedDocSection[] {
  const files = safeUnzipOfficeArchive(buffer);
  const decoder = new TextDecoder('utf-8', { fatal: false });

  // Parse shared strings table
  const sharedStrings: string[] = [];
  const ssBytes = files['xl/sharedStrings.xml'];
  if (ssBytes) {
    const ssXml = decoder.decode(ssBytes);
    for (const siMatch of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)) {
      sharedStrings.push(stripXmlTags(siMatch[1] || ''));
    }
  }

  // Parse sheet names in workbook order
  const sheetNames: string[] = [];
  const wbBytes = files['xl/workbook.xml'];
  if (wbBytes) {
    const wbXml = decoder.decode(wbBytes);
    for (const sMatch of wbXml.matchAll(/<sheet\b[^>]*\bname=["']([^"']+)["']/gi)) {
      sheetNames.push(decodeXmlEntities(sMatch[1] || 'Sheet'));
    }
  }

  const sheetFiles = Object.keys(files)
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number.parseInt(a.match(/(\d+)/)?.[1] || '0', 10);
      const nb = Number.parseInt(b.match(/(\d+)/)?.[1] || '0', 10);
      return na - nb;
    });

  const sections: AnalyzedDocSection[] = [];

  for (let idx = 0; idx < sheetFiles.length; idx += 1) {
    const sheetXml = decoder.decode(files[sheetFiles[idx]]);
    const title = sheetNames[idx] || `Sheet ${idx + 1}`;
    const rows: string[][] = [];

    for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
      const rowXml = rowMatch[1] || '';
      const cells: string[] = [];
      for (const cellMatch of rowXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)) {
        const attrs = cellMatch[1] || '';
        const body = cellMatch[2] || '';
        const refMatch = attrs.match(/\br=["']([A-Z]+\d+)["']/i);
        const typeMatch = attrs.match(/\bt=["']([^"']+)["']/i);
        const colIdx = refMatch ? colRefToIndex(refMatch[1]) : cells.length;
        const cellType = typeMatch?.[1] || '';

        let val = '';
        if (cellType === 'inlineStr') {
          val = stripXmlTags(body);
        } else {
          const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
          const rawVal = vMatch ? vMatch[1].trim() : '';
          if (cellType === 's') {
            const sIdx = Number.parseInt(rawVal, 10);
            val = Number.isFinite(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : rawVal;
          } else {
            val = decodeXmlEntities(rawVal);
          }
        }
        cells[colIdx] = val.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      }
      if (cells.some((c) => c && c.length > 0)) {
        rows.push(cells.map((c) => c ?? ''));
      }
      if (rows.length >= 250) break;
    }

    if (rows.length > 0) {
      const colCount = Math.max(...rows.map((r) => r.length));
      const pad = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] ?? '');
      const header = pad(rows[0]);
      const mdLines = [
        `| ${header.join(' | ')} |`,
        `| ${header.map(() => '---').join(' | ')} |`,
        ...rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`),
      ];
      sections.push({ title, content: mdLines.join('\n') });
    }
  }

  if (sections.length === 0) {
    throw new ImportValidationError('No populated worksheets found in Excel (.xlsx) workbook.');
  }
  return sections;
}

function extractSlidesSections(buffer: Buffer): AnalyzedDocSection[] {
  const files = safeUnzipOfficeArchive(buffer);
  const decoder = new TextDecoder('utf-8', { fatal: false });

  const slideKeys = Object.keys(files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number.parseInt(a.match(/(\d+)/)?.[1] || '0', 10);
      const nb = Number.parseInt(b.match(/(\d+)/)?.[1] || '0', 10);
      return na - nb;
    });

  const sections: AnalyzedDocSection[] = [];
  for (const key of slideKeys) {
    const num = key.match(/(\d+)/)?.[1] || String(sections.length + 1);
    const slideText = stripXmlTags(decoder.decode(files[key]), /<\/a:p>/g);
    const notesKey = `ppt/notesSlides/notesSlide${num}.xml`;
    const notesText = files[notesKey]
      ? stripXmlTags(decoder.decode(files[notesKey]), /<\/a:p>/g)
      : '';
    const combined = [
      slideText || '(Empty slide text)',
      ...(notesText ? [`\n[Speaker Notes]\n${notesText}`] : []),
    ].join('\n');
    sections.push({ title: `Slide ${num}`, content: combined });
  }

  if (sections.length === 0) {
    throw new ImportValidationError('No slides found in PowerPoint (.pptx) presentation.');
  }
  return sections;
}

function extractCsvSections(fileName: string, buffer: Buffer): AnalyzedDocSection[] {
  const raw = buffer.toString('utf8').trim();
  if (!raw) throw new ImportValidationError('Spreadsheet CSV file is empty.');
  const lines = raw.split(/\r?\n/).slice(0, 250);
  const rows = lines.map((line) =>
    line.split(',').map((cell) => cell.trim().replace(/^"(.*)"$/, '$1').replace(/\|/g, '\\|')),
  );
  const cols = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: cols }, (_, i) => r[i] ?? '');
  const header = pad(rows[0]);
  const md = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`),
  ].join('\n');
  return [{ title: path.basename(fileName), content: md }];
}

export async function analyzeUploadedDocument(params: {
  fileName: string;
  base64Data: string;
  prompt?: string;
}): Promise<DocumentAnalysisResult> {
  const startedAt = Date.now();
  const cleanName = path.basename(params.fileName.trim() || 'document');
  const ext = path.extname(cleanName).toLowerCase();

  let buffer: Buffer;
  try {
    buffer = Buffer.from(params.base64Data, 'base64');
  } catch {
    throw new ImportValidationError('Invalid base64 document payload.');
  }

  if (buffer.length === 0) {
    throw new ImportValidationError('Uploaded file is empty.');
  }
  if (buffer.length > MAX_DOC_BYTES) {
    throw new ImportValidationError('Document exceeds 10 MB size limit.');
  }

  const userGoal =
    (params.prompt || '').trim() ||
    'Read this document thoroughly and provide: (1) an Executive Summary, (2) Key Insights / Data Points / Decisions, and (3) Action Items or Risks.';

  let docKind: AnalyzedDocKind;
  let mimeType: string;
  let sections: AnalyzedDocSection[] = [];
  let extractedText = '';

  if (ext === '.pdf') {
    if (buffer.subarray(0, 4).toString('ascii') !== '%PDF') {
      throw new ImportValidationError('Invalid PDF file header (%PDF signature missing).');
    }
    docKind = 'pdf';
    mimeType = 'application/pdf';
  } else if (ext === '.docx') {
    docKind = 'word';
    mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    sections = extractWordSections(buffer);
    extractedText = sections.map((s) => `## ${s.title}\n${s.content}`).join('\n\n').slice(0, 110_000);
  } else if (ext === '.xlsx') {
    docKind = 'excel';
    mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    sections = extractExcelSections(buffer);
    extractedText = sections.map((s) => `## ${s.title}\n${s.content}`).join('\n\n').slice(0, 110_000);
  } else if (ext === '.pptx') {
    docKind = 'slides';
    mimeType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    sections = extractSlidesSections(buffer);
    extractedText = sections.map((s) => `## ${s.title}\n${s.content}`).join('\n\n').slice(0, 110_000);
  } else if (ext === '.csv') {
    docKind = 'csv';
    mimeType = 'text/csv';
    sections = extractCsvSections(cleanName, buffer);
    extractedText = sections[0]?.content.slice(0, 110_000) || '';
  } else if (ext === '.txt' || ext === '.md' || ext === '.markdown') {
    docKind = 'text';
    mimeType = ext === '.md' || ext === '.markdown' ? 'text/markdown' : 'text/plain';
    extractedText = buffer.toString('utf8').slice(0, 110_000);
    sections = [{ title: cleanName, content: extractedText }];
  } else {
    throw new ImportValidationError(
      'Unsupported file format. Upload PDF (.pdf), Word (.docx), Excel (.xlsx / .csv), PowerPoint Slides (.pptx), Markdown (.md), or Text (.txt).',
    );
  }

  const apiKey = getConfiguredApiKey();
  if (!apiKey) {
    if (docKind === 'pdf') {
      throw new AiServiceError(
        'PDF multimodal reading & summarization requires GEMINI_API_KEY configured on the server.',
        422,
        'MISSING_API_KEY',
      );
    }
    return {
      ok: true,
      fileName: cleanName,
      docKind,
      mimeType,
      charCount: extractedText.length,
      extractedText,
      sections,
      aiSummary: null,
      aiConfigured: false,
      aiNotice:
        'GEMINI_API_KEY is not configured on the server. Extracted document content is ready to inspect or attach to chat once configured.',
      durationMs: Date.now() - startedAt,
    };
  }

  try {
    const { ai } = await getGenAiClient();
    const contents =
      docKind === 'pdf'
        ? [
            {
              inlineData: {
                data: buffer.toString('base64'),
                mimeType: 'application/pdf',
              },
            },
            `Analyze the attached PDF "${cleanName}".\n\nInstruction: ${userGoal}`,
          ]
        : `Analyze the following ${docKind.toUpperCase()} document "${cleanName}".\n\nInstruction: ${userGoal}\n\nDocument Content:\n${extractedText}`;

    const resp = await ai.models.generateContent({
      model: PRISM_AI_MODEL,
      contents,
      config: {
        systemInstruction:
          'You are PRISM AI Document Analyst. Summarize PDFs, Word documents, Excel spreadsheets, and PowerPoint presentations with crisp headings, exact metrics, and zero hallucinated facts.',
        temperature: 0.2,
      },
    });

    const summary = (resp.text || '').trim();
    if (docKind === 'pdf') {
      extractedText = summary;
      sections = [{ title: 'Gemini PDF Analysis', content: summary }];
    }

    return {
      ok: true,
      fileName: cleanName,
      docKind,
      mimeType,
      charCount: extractedText.length,
      extractedText,
      sections,
      aiSummary: summary || null,
      aiConfigured: true,
      model: PRISM_AI_MODEL,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    throw mapProviderError(err);
  }
}
