import { join } from 'node:path';
import { deepRemove, listWorktrees, prunePreview, worktreeSizes } from './lib/git';
import { HttpError } from './lib/http';
import { addRepo, getRoots, removeRepo } from './lib/repos';

const PORT = Number(process.env.PORT) || 4600;
const PUBLIC_DIR = join(import.meta.dir, 'public');
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

function isTrustedRequest({ req }: { req: Request }) {
  const host = req.headers.get('host') ?? '';
  if (!ALLOWED_HOSTS.has(host)) return false;
  if (req.method === 'GET') return true;
  const origin = req.headers.get('origin');
  return origin !== null && ALLOWED_HOSTS.has(origin.replace(/^http:\/\//, ''));
}

async function readJson(req: Request) {
  try {
    return await req.json();
  } catch {
    throw new HttpError(400, 'Expected JSON');
  }
}

async function handleApi({ req, url }: { req: Request; url: URL }) {
  const route = `${req.method} ${url.pathname}`;
  switch (route) {
    case 'GET /api/repos': {
      const roots = await getRoots();
      return { repos: roots, needsSetup: roots.length === 0 };
    }
    case 'POST /api/repos': {
      const { path } = (await readJson(req)) as { path?: string };
      return { repo: await addRepo({ path: path ?? '' }) };
    }
    case 'DELETE /api/repos': {
      const { root } = (await readJson(req)) as { root?: string };
      await removeRepo({ root: root ?? '' });
      return { ok: true };
    }
    case 'GET /api/worktrees':
      return listWorktrees({ brief: url.searchParams.has('brief') });
    case 'GET /api/worktrees/sizes':
      return worktreeSizes({ force: url.searchParams.has('force') });
    case 'GET /api/worktrees/prune-preview':
      return prunePreview();
    case 'POST /api/worktrees/remove': {
      const body = (await readJson(req)) as { path?: string; requireClean?: boolean; forceLocked?: boolean };
      if (typeof body.path !== 'string' || !body.path) throw new HttpError(400, 'Path is required');
      return { steps: await deepRemove({ path: body.path, requireClean: body.requireClean === true, forceLocked: body.forceLocked === true }) };
    }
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

console.log(`Magic Dev Center on http://localhost:${PORT}`);
