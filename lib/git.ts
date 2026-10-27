import { existsSync } from 'node:fs';
import { getPrStateByBranch } from './gh';
import { REPO_ROOT, run, runOrThrow } from './run';

type RawWorktree = { path: string; head: string; branch: string | null; prunable: boolean; isMain: boolean };

async function listRaw() {
  const out = await runOrThrow({ cmd: ['git', 'worktree', 'list', '--porcelain'] });
  const blocks = out.trim().split('\n\n');
  return blocks.map((block, i): RawWorktree => {
    const lines = block.split('\n');
    const get = (key: string) => lines.find((l) => l.startsWith(`${key} `))?.slice(key.length + 1);
    const branchRef = get('branch');
    return {
      path: get('worktree') ?? '',
      head: get('HEAD') ?? '',
      branch: branchRef ? branchRef.replace(/^refs\/heads\//, '') : null,
      prunable: lines.some((l) => l.startsWith('prunable')),
      isMain: i === 0,
    };
  });
}

async function dirtyCount({ path }: { path: string }) {
  const { stdout, code } = await run({ cmd: ['git', '-C', path, 'status', '--porcelain'] });
  if (code !== 0) return null;
  return stdout.split('\n').filter(Boolean).length;
}

async function lastCommitDate({ path }: { path: string }) {
  const { stdout, code } = await run({ cmd: ['git', '-C', path, 'log', '-1', '--format=%cI'] });
  return code === 0 ? stdout.trim() : null;
}

export async function listWorktrees() {
  const raw = await listRaw();
  const branches = raw.filter((w) => w.branch && !w.isMain).map((w) => w.branch as string);
  const prStates = await getPrStateByBranch({ branches }).catch(() => ({}) as Record<string, null>);
  return Promise.all(
    raw.map(async (w) => {
      const missing = w.prunable || !existsSync(w.path);
      const [dirty, lastCommit] = missing ? [null, null] : await Promise.all([dirtyCount(w), lastCommitDate(w)]);
      const pr = w.branch ? (prStates[w.branch] ?? null) : null;
      const prDone = pr?.state === 'MERGED' || pr?.state === 'CLOSED';
      return { ...w, missing, dirty, lastCommit, pr, stale: !w.isMain && (missing || prDone) };
    }),
  );
}

let sizeCache: { at: number; sizes: Record<string, number | null> } | null = null;
const SIZE_TTL_MS = 10 * 60 * 1000;

export async function worktreeSizes({ force }: { force: boolean }) {
  if (!force && sizeCache && Date.now() - sizeCache.at < SIZE_TTL_MS) return sizeCache.sizes;
  // The main checkout contains .claude/worktrees, so its size double counts and is slow.
  const raw = (await listRaw()).filter((w) => !w.isMain);
  const entries = await Promise.all(
    raw.map(async (w) => {
      if (!existsSync(w.path)) return [w.path, null] as const;
      const { stdout, code } = await run({ cmd: ['du', '-sk', w.path] });
      return [w.path, code === 0 ? Number(stdout.split('\t')[0]) * 1024 : null] as const;
    }),
  );
  sizeCache = { at: Date.now(), sizes: Object.fromEntries(entries) };
  return sizeCache.sizes;
}

export async function deepRemove({ path, requireClean }: { path: string; requireClean: boolean }) {
  const target = (await listRaw()).find((w) => w.path === path);
  if (!target) throw new HttpError(400, 'Path is not a known worktree');
  if (target.isMain) throw new HttpError(400, 'Refusing to remove the main worktree');
  if (target.path === REPO_ROOT) throw new HttpError(400, 'Refusing to remove the repo root');
  if (requireClean && existsSync(target.path)) {
    const dirty = await dirtyCount(target);
    if (dirty !== 0) throw new HttpError(409, `Skipped: ${dirty ?? 'unknown'} uncommitted changes`);
  }

  // Also handles a missing directory, and only touches this worktree. `git worktree prune`
  // would drop every missing worktree at once and leave their branches behind.
  const missing = !existsSync(target.path);
  await runOrThrow({ cmd: ['git', 'worktree', 'remove', '--force', target.path] });
  const steps = [missing ? `cleared missing ${target.path}` : `removed ${target.path}`];
  if (target.branch) {
    const { code, stderr } = await run({ cmd: ['git', 'branch', '-D', target.branch] });
    steps.push(code === 0 ? `deleted branch ${target.branch}` : `branch ${target.branch} not deleted: ${stderr.trim()}`);
  }
  sizeCache = null;
  return steps;
}

export async function prunePreview() {
  const worktrees = await listWorktrees();
  const stale = worktrees.filter((w) => w.stale);
  return {
    remove: stale.filter((w) => w.missing || w.dirty === 0),
    skippedDirty: stale.filter((w) => !w.missing && (w.dirty ?? 1) > 0),
  };
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
