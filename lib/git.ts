import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { basename } from 'node:path';
import { getPrMatches, getPrStateByBranch, type PrRef } from './gh';
import { HttpError } from './http';
import { parsePorcelain, type RawWorktree, worktreeFlags } from './porcelain';
import { getRoots } from './repos';
import { run, runOrThrow } from './run';

const BASE_HEADS = new Set(['main', 'master', 'stage', 'develop', 'HEAD']);
const BASE_REFS = ['origin/main', 'origin/stage', 'origin/master'];
// A commit already on main is an ancestor of every later branch. Asking GitHub about all of
// them is what made the list take several seconds, and none of them is "the" PR.
const REMOTE_MATCH_LIMIT = 3;

async function listRaw(root: string) {
  const out = await runOrThrow({ cmd: ['git', 'worktree', 'list', '--porcelain'], cwd: root });
  return parsePorcelain(out);
}

async function dirtyCount(path: string) {
  const { stdout, code } = await run({ cmd: ['git', '-C', path, 'status', '--porcelain'] });
  if (code !== 0) return null;
  return stdout.split('\n').filter(Boolean).length;
}

async function lastCommitDate(path: string) {
  const { stdout, code } = await run({ cmd: ['git', '-C', path, 'log', '-1', '--format=%cI'] });
  return code === 0 ? stdout.trim() : null;
}

async function onBaseBranch({ root, sha }: { root: string; sha: string }) {
  const checks = await Promise.all(
    BASE_REFS.map(async (ref) => (await run({ cmd: ['git', 'merge-base', '--is-ancestor', sha, ref], cwd: root })).code === 0),
  );
  return checks.some(Boolean);
}

// Remote heads that contain this commit, minus the base branches. After a merge the
// head branch is often deleted, so this list can be empty even though the PR merged.
async function remoteHeadsContaining({ root, sha }: { root: string; sha: string }) {
  const { stdout, code } = await run({
    cmd: ['git', 'branch', '-r', '--contains', sha, '--format=%(refname:short)'],
    cwd: root,
  });
  if (code !== 0) return [];
  const heads = new Set<string>();
  for (const line of stdout.split('\n')) {
    const ref = line.trim();
    const slash = ref.indexOf('/');
    if (slash < 0 || ref.endsWith('/HEAD')) continue;
    const head = ref.slice(slash + 1);
    if (!BASE_HEADS.has(head)) heads.add(head);
  }
  return heads.size > REMOTE_MATCH_LIMIT ? [] : [...heads];
}

// One clear PR, or nothing. Several PRs for one commit is not enough to call it stale.
function pickPr({ candidates }: { candidates: PrRef[] }) {
  const unique = [...new Map(candidates.map((pr) => [pr.number, pr])).values()];
  if (unique.length <= 1) return unique[0] ?? null;
  const open = unique.filter((pr) => pr.state === 'OPEN');
  if (open.length === 1) return open[0];
  const done = unique.filter((pr) => pr.state === 'MERGED' || pr.state === 'CLOSED');
  if (open.length === 0 && done.length === 1) return done[0];
  return null;
}

async function matchPrs({ root, raw }: { root: string; raw: RawWorktree[] }) {
  const chosen = new Map<string, PrRef | null>();
  const linked = raw.filter((w) => !w.isMain && w.head);
  if (!linked.length) return { chosen, warning: null as string | null };

  const localNames = [...new Set(linked.flatMap((w) => (w.branch ? [w.branch] : [])))];
  const shas = [...new Set(linked.map((w) => w.head))];
  let warning: string | null = null;
  let byBranch: Record<string, PrRef | null> = {};
  let byCommit: Record<string, PrRef[]> = {};
  try {
    ({ byBranch, byCommit } = await getPrMatches({ cwd: root, branches: localNames, shas }));
  } catch (err) {
    return { chosen, warning: (err as Error).message };
  }

  const unmatched: RawWorktree[] = [];
  for (const w of linked) {
    const local = w.branch ? (byBranch[w.branch] ?? null) : null;
    const pr = local ?? pickPr({ candidates: byCommit[w.head] ?? [] });
    if (pr) chosen.set(w.path, pr);
    else unmatched.push(w);
  }

  const offBase: RawWorktree[] = [];
  await Promise.all(
    unmatched.map(async (w) => {
      if (!(await onBaseBranch({ root, sha: w.head }))) offBase.push(w);
    }),
  );
  const remoteHeads = new Map<string, string[]>();
  await Promise.all(
    offBase.map(async (w) => {
      remoteHeads.set(w.path, await remoteHeadsContaining({ root, sha: w.head }));
    }),
  );
  const remoteNames = [...new Set([...remoteHeads.values()].flat())];
  let prByRemote: Record<string, PrRef | null> = {};
  try {
    prByRemote = await getPrStateByBranch({ cwd: root, branches: remoteNames });
  } catch (err) {
    warning = (err as Error).message;
  }
  for (const w of unmatched) {
    const remote = (remoteHeads.get(w.path) ?? []).flatMap((branch) => {
      const pr = prByRemote[branch];
      return pr ? [pr] : [];
    });
    const pr = pickPr({ candidates: remote });
    if (pr) chosen.set(w.path, pr);
  }
  return { chosen, warning };
}

async function worktreeDetail(w: RawWorktree) {
  const missing = w.prunable || !existsSync(w.path);
  const [dirty, lastCommit] = missing ? [null, null] : await Promise.all([dirtyCount(w.path), lastCommitDate(w.path)]);
  return { missing, dirty, lastCommit };
}

function present(w: RawWorktree) {
  return {
    path: w.path,
    head: w.head,
    branch: w.branch,
    isMain: w.isMain,
    locked: w.locked,
    lockReason: w.lockReason,
  };
}

export type WorktreeRow = ReturnType<typeof present> & {
  missing: boolean;
  dirty: number | null;
  lastCommit: string | null;
  pr: PrRef | null;
  reason: string | null;
  stale: boolean;
  held: boolean;
  repoRoot: string;
  repoName: string;
};

export type RepoGroup = {
  root: string;
  name: string;
  error: string | null;
  prWarning: string | null;
  worktrees: WorktreeRow[];
};

async function listOne({ root, brief }: { root: string; brief: boolean }): Promise<RepoGroup> {
  const name = basename(root);
  try {
    const raw = await listRaw(root);
    const repoName = basename(raw[0]?.path || root);
    if (brief) {
      const worktrees = raw.map((w): WorktreeRow => {
        const missing = w.prunable || !existsSync(w.path);
        return {
          ...present(w),
          missing,
          dirty: null,
          lastCommit: null,
          pr: null,
          ...worktreeFlags({ isMain: w.isMain, missing, locked: w.locked, prState: null }),
          repoRoot: root,
          repoName,
        };
      });
      return { root, name: repoName, error: null, prWarning: null, worktrees };
    }

    const [match, details] = await Promise.all([matchPrs({ root, raw }), Promise.all(raw.map((w) => worktreeDetail(w)))]);
    const worktrees = raw.map((w, i): WorktreeRow => {
      const pr = match.chosen.get(w.path) ?? null;
      return {
        ...present(w),
        ...details[i],
        pr,
        ...worktreeFlags({ isMain: w.isMain, missing: details[i].missing, locked: w.locked, prState: pr?.state ?? null }),
        repoRoot: root,
        repoName,
      };
    });
    return { root, name: repoName, error: null, prWarning: match.warning, worktrees };
  } catch (err) {
    return { root, name, error: (err as Error).message, prWarning: null, worktrees: [] };
  }
}

export async function listWorktrees({ brief }: { brief: boolean }) {
  const roots = await getRoots();
  const repos = await Promise.all(roots.map((root) => listOne({ root, brief })));
  return { repos };
}

const sizeCache = new Map<string, { at: number; bytes: number | null }>();
const SIZE_TTL_MS = 10 * 60 * 1000;

export async function worktreeSizes({ force }: { force: boolean }) {
  const { repos } = await listWorktrees({ brief: true });
  const paths = repos.flatMap((repo) => repo.worktrees.filter((w) => !w.isMain && !w.missing).map((w) => w.path));
  const now = Date.now();
  const sizes: Record<string, number | null> = {};
  await Promise.all(
    paths.map(async (path) => {
      const hit = sizeCache.get(path);
      if (!force && hit && now - hit.at < SIZE_TTL_MS) {
        sizes[path] = hit.bytes;
        return;
      }
      const { stdout, code } = await run({ cmd: ['du', '-sk', path] });
      const bytes = code === 0 ? Number(stdout.split('\t')[0]) * 1024 : null;
      sizeCache.set(path, { at: now, bytes });
      sizes[path] = bytes;
    }),
  );
  return sizes;
}

async function findWorktree(path: string) {
  const roots = await getRoots();
  for (const root of roots) {
    let raw: RawWorktree[];
    try {
      raw = await listRaw(root);
    } catch {
      continue;
    }
    const target = raw.find((w) => w.path === path);
    if (target) return { root, target };
  }
  return null;
}

export async function deepRemove({
  path,
  requireClean,
  forceLocked,
}: {
  path: string;
  requireClean: boolean;
  forceLocked: boolean;
}) {
  const found = await findWorktree(path);
  if (!found) throw new HttpError(400, 'Path is not a known worktree');
  const { root, target } = found;
  const targetReal = existsSync(target.path) ? await realpath(target.path).catch(() => target.path) : target.path;
  const rootReal = await realpath(root).catch(() => root);
  if (target.isMain || targetReal === rootReal) throw new HttpError(400, 'Refusing to remove the main checkout');
  if (target.locked && !forceLocked) {
    throw new HttpError(409, target.lockReason ? `Locked: ${target.lockReason}` : 'Worktree is locked');
  }
  if (requireClean && existsSync(target.path)) {
    const dirty = await dirtyCount(target.path);
    if (dirty !== 0) throw new HttpError(409, `Skipped: ${dirty ?? 'unknown'} uncommitted changes`);
  }

  // Also handles a missing directory, and only touches this worktree. `git worktree prune`
  // would drop every missing worktree at once and leave their branches behind.
  const missing = !existsSync(target.path);
  await runOrThrow({ cmd: ['git', 'worktree', 'remove', '--force', target.path], cwd: root });
  const steps = [missing ? `cleared missing ${target.path}` : `removed ${target.path}`];
  if (target.branch) {
    const { code, stderr } = await run({ cmd: ['git', 'branch', '-D', target.branch], cwd: root });
    steps.push(code === 0 ? `deleted branch ${target.branch}` : `branch ${target.branch} not deleted: ${stderr.trim()}`);
  }
  sizeCache.delete(target.path);
  return steps;
}

export async function prunePreview() {
  const { repos } = await listWorktrees({ brief: false });
  const rows = repos.flatMap((repo) => repo.worktrees);
  return {
    remove: rows.filter((w) => w.stale && (w.missing || w.dirty === 0)),
    skippedDirty: rows.filter((w) => w.stale && !w.missing && w.dirty !== 0),
    skippedLocked: rows.filter((w) => w.held),
    prWarnings: repos.flatMap((repo) => (repo.prWarning ? [`${repo.name}: ${repo.prWarning}`] : [])),
  };
}
