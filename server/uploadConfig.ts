/**
 * Deployment-aware configurable limits for PRISM AI file, folder, and ZIP imports.
 * Replaces earlier hard-coded 15 MB restrictions with environment-driven caps.
 */

export interface UploadImportConfig {
  deploymentMode: 'vercel_serverless' | 'local_node';
  maxCompressedZipBytes: number;
  maxDecompressedBytes: number;
  maxUploadFiles: number;
  maxSingleFileBytes: number;
  maxFolderDepth: number;
  extractionTimeoutMs: number;
  maxCompressionRatio: number;
  maxRequestChunkBytes: number;
  requestJsonBodyLimit: string;
  analysisPayloadMaxChars: number;
  directObjectStorageConfigured: boolean;
  directObjectStorageNote: string;
}

function readPositiveIntEnv(name: string, fallback: number, min = 1): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

export function getUploadImportConfig(): UploadImportConfig {
  const isVercel = Boolean(process.env.VERCEL);
  const directBucket = (process.env.PRISM_UPLOAD_STORAGE_BUCKET || '').trim();

  // Vercel Serverless Functions enforce a ~4.5 MB single HTTP payload ceiling and finite /tmp disk (~512 MB),
  // whereas local Node.js runtime allows larger request payloads and local extraction.
  const defaultCompressedMb = isVercel ? 50 : 200;
  const defaultDecompressedMb = isVercel ? 100 : 250;
  const defaultMaxFiles = isVercel ? 1500 : 2500;
  const defaultSingleFileKb = 1024; // 1 MB per source file
  const defaultChunkBytes = isVercel ? 2_500_000 : 8_000_000;
  const defaultJsonLimit = process.env.PRISM_REQUEST_BODY_LIMIT?.trim() || (isVercel ? '4mb' : '50mb');

  return {
    deploymentMode: isVercel ? 'vercel_serverless' : 'local_node',
    maxCompressedZipBytes:
      readPositiveIntEnv('PRISM_MAX_UPLOAD_COMPRESSED_MB', defaultCompressedMb, 1) * 1024 * 1024,
    maxDecompressedBytes:
      readPositiveIntEnv('PRISM_MAX_UPLOAD_DECOMPRESSED_MB', defaultDecompressedMb, 1) * 1024 * 1024,
    maxUploadFiles: readPositiveIntEnv('PRISM_MAX_UPLOAD_FILES', defaultMaxFiles, 10),
    maxSingleFileBytes:
      readPositiveIntEnv('PRISM_MAX_SINGLE_FILE_KB', defaultSingleFileKb, 16) * 1024,
    maxFolderDepth: readPositiveIntEnv('PRISM_MAX_FOLDER_DEPTH', 24, 4),
    extractionTimeoutMs: readPositiveIntEnv('PRISM_EXTRACTION_TIMEOUT_MS', isVercel ? 40_000 : 90_000, 1000),
    maxCompressionRatio: readPositiveIntEnv('PRISM_MAX_ZIP_COMPRESSION_RATIO', 500, 10),
    maxRequestChunkBytes: readPositiveIntEnv('PRISM_MAX_UPLOAD_CHUNK_BYTES', defaultChunkBytes, 65_536),
    requestJsonBodyLimit: defaultJsonLimit,
    analysisPayloadMaxChars:
      readPositiveIntEnv('PRISM_MAX_ANALYSIS_CHARS', isVercel ? 2_500_000 : 8_000_000, 100_000),
    directObjectStorageConfigured: Boolean(directBucket),
    directObjectStorageNote: directBucket
      ? `Configured bucket "${directBucket}" for direct object-storage upload workflow.`
      : isVercel
        ? 'Vercel serverless enforces a 4.5 MB single HTTP body limit and 60s execution limit. Large archives use browser streaming extraction or <=2.5 MB chunked sessions; configure PRISM_UPLOAD_STORAGE_BUCKET + worker credentials for multi-hundred-MB cloud ingestion.'
        : 'Local Node.js runtime active: browser streaming ZIP extraction and chunked temp-disk session worker enabled without external storage credentials.',
  };
}
