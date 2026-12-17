import type { CodeProjectFile, FrameworkAnalysisResult } from '../../types/contracts';

/**
 * Mirrors server-side frameworkAnalyzer classification cleanly on the client so
 * Studio preview gives accurate, honest runtime feedback before mounting an iframe.
 */
export function inspectPreviewCompatibility(files: CodeProjectFile[]): FrameworkAnalysisResult {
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

  const stylePaths = files.filter((f) => /\.css$/i.test(f.path)).map((f) => f.path);
  const scriptPaths = files.filter((f) => /\.(m?js|cjs)$/i.test(f.path)).map((f) => f.path);
  const tsxCount = files.filter((f) => /\.(tsx|jsx|ts)$/i.test(f.path)).length;
  const pyCount = files.filter((f) => /\.py$/i.test(f.path)).length;

  const externalScriptWarnings: string[] = [];
  for (const file of files) {
    if (!/\.html?$/i.test(file.path)) continue;
    const matches = file.content.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi);
    for (const m of matches) {
      const src = (m[1] || '').trim();
      if (/^https?:\/\//i.test(src)) {
        externalScriptWarnings.push(`${file.path}: external script "${src}" blocked by sandbox CSP`);
      }
    }
  }

  if (allDeps['next'] || paths.has('next.config.js') || paths.has('next.config.mjs') || paths.has('next.config.ts')) {
    return {
      framework: 'nextjs',
      label: 'Next.js Application',
      previewSupported: false,
      previewReason:
        'Next.js SSR requires a Node build server rather than static browser sandbox execution.',
      entryHtmlPath: entryHtmlFile?.path ?? null,
      entryScriptPaths: scriptPaths,
      stylePaths,
      hasPackageJson: Boolean(pkgFile),
      externalScriptWarnings,
    };
  }

  const hasViteOrReact = Boolean(allDeps['react'] || allDeps['vite']);
  const hasCompiledScripts =
    Boolean(entryHtmlFile) &&
    scriptPaths.length > 0 &&
    !/type=["']module["'][^>]*\bsrc=["'][^"']*\.(tsx|jsx|ts)["']/i.test(entryHtmlFile?.content || '');

  if (hasViteOrReact && tsxCount > 0 && !hasCompiledScripts) {
    return {
      framework: 'react-vite',
      label: 'React / Vite (TSX/JSX)',
      previewSupported: false,
      previewReason:
        'Unbundled TSX/JSX module imports require a container build server (Vite/esbuild). Browser sandbox safely runs self-contained HTML/CSS/JS workspaces.',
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
        'Running in an isolated null-origin iframe (`sandbox="allow-scripts"`, CSP network isolation).',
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
      previewReason: 'Server-side Node/Express projects cannot execute in browser iframe preview.',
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
      previewReason: 'Python backend/CLI code cannot execute in browser iframe preview.',
      entryHtmlPath: null,
      entryScriptPaths: [],
      stylePaths,
      hasPackageJson: Boolean(pkgFile),
      externalScriptWarnings,
    };
  }

  return {
    framework: 'unknown',
    label: 'Source Files',
    previewSupported: false,
    previewReason: 'Add an `index.html` entry file to launch an isolated live browser preview.',
    entryHtmlPath: null,
    entryScriptPaths: scriptPaths,
    stylePaths,
    hasPackageJson: Boolean(pkgFile),
    externalScriptWarnings,
  };
}

function escapeInlineClosingTag(code: string, tag: string): string {
  const re = new RegExp(`</${tag}`, 'gi');
  return code.replace(re, `<\\/${tag}`);
}

function resolveWorkspaceFile(files: CodeProjectFile[], refPath: string): CodeProjectFile | null {
  const clean = refPath.replace(/^\.?\//, '').split('?')[0].split('#')[0].toLowerCase();
  return (
    files.find((f) => f.path.toLowerCase() === clean) ||
    files.find((f) => f.path.toLowerCase().endsWith(`/${clean}`)) ||
    null
  );
}

/**
 * Builds a strictly isolated HTML document with CSP blocking all network egress,
 * internal localhost probing, and same-origin parent access.
 */
export function buildSandboxedPreviewDocument(
  files: CodeProjectFile[],
  entryHtmlPath: string,
  channelToken: string,
): string {
  const entry = files.find((f) => f.path === entryHtmlPath);
  if (!entry) return '<!doctype html><html><body>Entry file missing.</body></html>';

  let html = entry.content;

  // Replace relative <link rel="stylesheet" href="..."> with inline <style>
  html = html.replace(
    /<link\b[^>]*href=["']([^"']+\.css[^"']*)["'][^>]*>/gi,
    (fullTag, href: string) => {
      if (/^https?:\/\//i.test(href)) return `<!-- blocked external stylesheet: ${href} -->`;
      const cssFile = resolveWorkspaceFile(files, href);
      if (!cssFile) return fullTag;
      return `<style data-prism-src="${cssFile.path}">\n${escapeInlineClosingTag(cssFile.content, 'style')}\n</style>`;
    },
  );

  // Replace relative <script src="..."> with inline <script> and block remote scripts
  html = html.replace(
    /<script\b[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi,
    (fullTag, src: string) => {
      if (/^https?:\/\//i.test(src)) {
        return `<script>console.warn("PRISM Sandbox blocked external script: " + ${JSON.stringify(src)});</script>`;
      }
      const jsFile = resolveWorkspaceFile(files, src);
      if (!jsFile) return fullTag;
      return `<script data-prism-src="${jsFile.path}">\n${escapeInlineClosingTag(jsFile.content, 'script')}\n</script>`;
    },
  );

  const cspMeta =
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; frame-src 'none';" />`;

  const bridgeScript = `<script>
(function() {
  var TOKEN = ${JSON.stringify(channelToken)};
  function post(type, message) {
    try {
      window.parent.postMessage({ source: 'prism-sandbox-preview', token: TOKEN, type: type, message: String(message).slice(0, 600) }, '*');
    } catch (_) {}
  }
  ['log', 'warn', 'error'].forEach(function(lvl) {
    var orig = console[lvl];
    console[lvl] = function() {
      var args = Array.prototype.slice.call(arguments).map(function(a) {
        if (typeof a === 'object') { try { return JSON.stringify(a); } catch(_) { return String(a); } }
        return String(a);
      }).join(' ');
      post(lvl, args);
      if (orig) return orig.apply(console, arguments);
    };
  });
  window.addEventListener('error', function(e) {
    post('error', (e && e.message) ? e.message : 'Uncaught runtime error');
  });
  window.addEventListener('unhandledrejection', function(e) {
    post('error', 'Unhandled promise rejection: ' + (e && e.reason ? e.reason : 'unknown'));
  });
  window.addEventListener('DOMContentLoaded', function() {
    post('ready', document.title || 'Loaded');
  });
  if (document.readyState !== 'loading') {
    post('ready', document.title || 'Loaded');
  }
})();
</script>`;

  if (/<head\b[^>]*>/i.test(html)) {
    html = html.replace(/<head\b([^>]*)>/i, `<head$1>\n${cspMeta}\n${bridgeScript}`);
  } else if (/<html\b[^>]*>/i.test(html)) {
    html = html.replace(/<html\b([^>]*)>/i, `<html$1><head>${cspMeta}${bridgeScript}</head>`);
  } else {
    html = `<!doctype html><html><head>${cspMeta}${bridgeScript}</head><body>${html}</body></html>`;
  }

  return html;
}
