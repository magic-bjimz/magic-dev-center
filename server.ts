import { join } from 'node:path';
import { getPrs, getViewerLogin, searchPrs } from './lib/gh';
import { deepRemove, HttpError, listWorktrees, prune, prunePreview, worktreeSizes } from './lib/git';
import { getAssignedIssues } from './lib/linear';
import { REPO_ROOT } from './lib/run';
import { getServices } from './lib/services';

const PORT = 4600;
const PUBLIC_DIR = join(import.meta.dir, 'public');
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

// Blocks other web pages (and DNS rebinding) from calling the delete endpoints.
function isTrustedRequest({ req }: { req: Request }) {
  const host = req.headers.get('host') ?? '';
  if (!ALLOWED_HOSTS.has(host)) return false;
  if (req.method === 'GET') return true;
  const origin = req.headers.get('origin');
  return origin !== null && ALLOWED_HOSTS.has(origin.replace(/^http:\/\//, ''));
}

function parsePinned({ url }: { url: URL }) {
  return (url.searchParams.get('pinned') ?? '')
    .split(',')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 50);
}

async function handleApi({ req, url }: { req: Request; url: URL }) {
  const route = `${req.method} ${url.pathname}`;
  switch (route) {
    case 'GET /api/meta':
      return { repoRoot: REPO_ROOT, viewer: await getViewerLogin() };
    case 'GET /api/prs':
      return getPrs({ pinned: parsePinned({ url }) });
    case 'GET /api/prs/search':
      return searchPrs({ q: url.searchParams.get('q') ?? '' });
    case 'GET /api/worktrees':
      return listWorktrees();
    case 'GET /api/worktrees/sizes':
      return worktreeSizes({ force: url.searchParams.has('force') });
    case 'GET /api/worktrees/prune-preview':
      return prunePreview();
    case 'POST /api/worktrees/remove': {
      const { path } = (await req.json()) as { path?: string };
      if (typeof path !== 'string' || !path) throw new HttpError(400, 'path is required');
      return { steps: await deepRemove({ path }) };
    }
    case 'POST /api/worktrees/prune':
      return { report: await prune() };
    case 'GET /api/linear':
      return getAssignedIssues();
    case 'GET /api/services':
      return getServices();
    default:
      throw new HttpError(404, `No route ${route}`);
  }
}

Bun.serve({
  hostname: '127.0.0.1',
  port: PORT,
  // du on large worktrees takes longer than the 10s default.
  idleTimeout: 255,
  async fetch(req) {
    if (!isTrustedRequest({ req })) return new Response('Forbidden', { status: 403 });
    const url = new URL(req.url);

    if (url.pathname.startsWith('/api/')) {
      try {
        return Response.json(await handleApi({ req, url }));
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        console.error(`[api] ${req.method} ${url.pathname}:`, (err as Error).message);
        return Response.json({ error: (err as Error).message }, { status });
      }
    }

    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (name.includes('..') || name.includes('/')) return new Response('Not found', { status: 404 });
    const file = Bun.file(join(PUBLIC_DIR, name));
    if (!(await file.exists())) return new Response('Not found', { status: 404 });
    const headers = name.endsWith('.webmanifest') ? { 'Content-Type': 'application/manifest+json' } : undefined;
    return new Response(file, { headers });
  },
});

console.log(`MagicDev Center on http://localhost:${PORT} (repo ${REPO_ROOT})`);
