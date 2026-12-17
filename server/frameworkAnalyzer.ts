import type { FrameworkAnalysisResult, ImportedFileEntry } from '../src/types/contracts.ts';

function detectExternalScripts(files: ImportedFileEntry[]): string[] {
  const warnings: string[] = [];
  for (const file of files) {
    if (!/\.html?$/i.test(file.path)) continue;
    const matches = file.content.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi);
    for (const m of matches) {
      const src = (m[1] || '').trim();
      if (/^https?:\/\//i.test(src)) {
        warnings.push(`${file.path}: external script (${src}) blocked in isolated preview CSP`);
      }
    }
  }
  return warnings.slice(0, 8);
}

/**
 * Inspects an imported workspace file set and determines framework type and
 * whether an isolated browser sandbox preview can execute safely without a
 * separate container build server.
 */
export function analyzeImportedFramework(
  files: Array<Pick<ImportedFileEntry, 'path' | 'content' | 'language'>>,
): FrameworkAnalysisResult {
  const paths = new Set(files.map((f) => f.path.toLowerCase()));
  const pkgFile = files.find((f) => f.path.toLowerCase() === 'package.json');
  let pkgJson: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null = null;

  if (pkgFile) {
    try {
      pkgJson = JSON.parse(pkgFile.content) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
    } catch {
      pkgJson = null;
    }
  }

  const allDeps = {
    ...(pkgJson?.dependencies || {}),
    ...(pkgJson?.devDependencies || {}),
  };

  const entryHtmlFile =
    files.find((f) => f.path.toLowerCase() === 'index.html') ||
    files.find((f) => f.path.toLowerCase() === 'public/index.html') ||
    files.find((f) => /\.html?$/i.test(f.path));

  const stylePaths = files
    .filter((f) => /\.css$/i.test(f.path))
    .map((f) => f.path);

  const scriptPaths = files
    .filter((f) => /\.(m?js|cjs)$/i.test(f.path))
    .map((f) => f.path);

  const tsxCount = files.filter((f) => /\.(tsx|jsx|ts)$/i.test(f.path)).length;
  const pyCount = files.filter((f) => /\.py$/i.test(f.path)).length;
  const externalScriptWarnings = detectExternalScripts(
    files.map((f) => ({
      path: f.path,
      content: f.content,
      language: f.language,
      size: f.content.length,
      lines: 0,
    })),
  );

  if (allDeps['next'] || paths.has('next.config.js') || paths.has('next.config.mjs') || paths.has('next.config.ts')) {
    return {
      framework: 'nextjs',
      label: 'Next.js Application',
      previewSupported: false,
      previewReason:
        'Next.js SSR and React Server Components require a Node build server rather than static browser sandbox execution.',
      entryHtmlPath: entryHtmlFile?.path ?? null,
      entryScriptPaths: scriptPaths,
      stylePaths,
      hasPackageJson: Boolean(pkgFile),
      externalScriptWarnings,
    };
  }

  const hasViteOrReact = Boolean(allDeps['react'] || allDeps['vite']);
  const hasCompiledBundleScripts =
    Boolean(entryHtmlFile) &&
    scriptPaths.length > 0 &&
    !/type=["']module["'][^>]*\bsrc=["'][^"']*\.(tsx|jsx|ts)["']/i.test(entryHtmlFile?.content || '');

  if (hasViteOrReact && tsxCount > 0 && !hasCompiledBundleScripts) {
    return {
      framework: 'react-vite',
      label: 'React / Vite (TypeScript/JSX)',
      previewSupported: false,
      previewReason:
        'TSX/JSX module imports require a local or container Vite/esbuild bundler; use a static HTML+JS bundle or built dist/ for sandboxed iframe preview.',
      entryHtmlPath: entryHtmlFile?.path ?? null,
      entryScriptPaths: scriptPaths,
      stylePaths,
      hasPackageJson: Boolean(pkgFile),
      externalScriptWarnings,
    };
  }

  if (entryHtmlFile) {
    return {
      framework: 'static-web',
      label: 'Static HTML / CSS / JavaScript',
      previewSupported: true,
      previewReason:
        'Runs safely inside an isolated sandboxed iframe (`sandbox="allow-scripts"`, CSP network isolation, no parent origin access).',
      entryHtmlPath: entryHtmlFile.path,
      entryScriptPaths: scriptPaths,
      stylePaths,
      hasPackageJson: Boolean(pkgFile),
      externalScriptWarnings,
    };
  }

  if (allDeps['express'] || allDeps['fastify'] || paths.has('server.ts') || paths.has('server.js')) {
    return {
      framework: 'node-express',
      label: 'Node.js / Express Backend',
      previewSupported: false,
      previewReason:
        'Server-side Node/Express applications cannot execute inside a browser iframe sandbox and are kept isolated from host APIs.',
      entryHtmlPath: null,
      entryScriptPaths: scriptPaths,
      stylePaths,
      hasPackageJson: Boolean(pkgFile),
      externalScriptWarnings,
    };
  }

  if (pyCount > 0 || paths.has('requirements.txt')) {
    return {
      framework: 'python',
      label: 'Python Project',
      previewSupported: false,
      previewReason: 'Python server/CLI code requires a backend runtime and is not executed in browser preview.',
      entryHtmlPath: null,
      entryScriptPaths: [],
      stylePaths,
      hasPackageJson: Boolean(pkgFile),
      externalScriptWarnings,
    };
  }

  return {
    framework: 'unknown',
    label: 'Source Library / Code Snippet',
    previewSupported: false,
    previewReason:
      'No HTML entry file (`index.html`) found in workspace. Static preview supports HTML/CSS/JS bundles.',
    entryHtmlPath: null,
    entryScriptPaths: scriptPaths,
    stylePaths,
    hasPackageJson: Boolean(pkgFile),
    externalScriptWarnings,
  };
}
