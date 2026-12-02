import { mkdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { HttpError } from './http';
import { parsePorcelain } from './porcelain';
import { run, runOrThrow } from './run';

export type RepoRef = {
  root: string;
  name: string;
  commonDir: string;
  note: string | null;
};

function settingsPath() {
  return process.env.MDC_SETTINGS ?? join(import.meta.dir, '../data/repos.json');
}

export function expandHome(path: string) {
  const trimmed = path.trim();
  if (trimmed === '~') return homedir();
  if (trimmed.startsWith('~/')) return join(homedir(), trimmed.slice(2));
  return trimmed;
}

// A path is a seed. The stored root is the main checkout, which is what `git worktree list` keys off.
export async function inspectRepo(input: string): Promise<RepoRef> {
  const expanded = expandHome(input);
  if (!isAbsolute(expanded)) throw new HttpError(400, 'Use an absolute path');
  let dir: string;
  try {
    dir = await realpath(expanded);
  } catch {
    throw new HttpError(400, 'No such directory');
  }
  if (!(await stat(dir)).isDirectory()) throw new HttpError(400, 'Path is not a directory');

  const inside = await run({ cmd: ['git', '-C', dir, 'rev-parse', '--is-inside-work-tree'] });
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') throw new HttpError(400, 'Not a git repository');

  const top = (await runOrThrow({ cmd: ['git', '-C', dir, 'rev-parse', '--show-toplevel'] })).trim();
  const commonRaw = (await runOrThrow({ cmd: ['git', '-C', dir, 'rev-parse', '--git-common-dir'] })).trim();
  const commonDir = await realpath(isAbsolute(commonRaw) ? commonRaw : resolve(top, commonRaw));
  const main = parsePorcelain(await runOrThrow({ cmd: ['git', '-C', dir, 'worktree', 'list', '--porcelain'] }))[0];
  if (!main) throw new HttpError(400, 'git worktree list returned nothing');
  const root = await realpath(main.path).catch(() => main.path);
  const seededTop = await realpath(top).catch(() => top);
  const name = basename(root);
  const note =
    root !== seededTop ? `That path is a worktree of ${name}. Watching the main checkout, which lists every worktree.` : null;
  return { root, name, commonDir, note };
}

let writing: Promise<unknown> = Promise.resolve();

function lock<T>(fn: () => Promise<T>): Promise<T> {
  const run = writing.then(fn);
  writing = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function readFile(): Promise<string[] | null> {
  const file = Bun.file(settingsPath());
  if (!(await file.exists())) return null;
  let data: { repos?: unknown };
  try {
    data = await file.json();
  } catch {
    throw new HttpError(500, 'data/repos.json is not valid JSON');
  }
  if (!Array.isArray(data.repos) || data.repos.some((r) => typeof r !== 'string')) {
    throw new HttpError(500, 'data/repos.json must be { repos: [absolute paths] }');
  }
  return data.repos;
}

async function writeFile(repos: string[]) {
  const path = settingsPath();
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `${JSON.stringify({ repos }, null, 2)}\n`);
}

// Missing file plus MDC_REPO seeds once. After the file exists, the page owns the list.
async function readOrSeed(): Promise<string[]> {
  const existing = await readFile();
  if (existing) return existing;
  const seed = process.env.MDC_REPO;
  if (seed?.startsWith('/')) {
    try {
      const repo = await inspectRepo(seed);
      await writeFile([repo.root]);
      console.log(`[repos] watching ${repo.root} (from MDC_REPO)`);
      return [repo.root];
    } catch (err) {
      console.error(`[repos] MDC_REPO ignored: ${(err as Error).message}`);
    }
  }
  return [];
}

export function getRoots() {
  return lock(() => readOrSeed());
}

async function commonDirOf(root: string) {
  try {
    return (await inspectRepo(root)).commonDir;
  } catch {
    return null;
  }
}

export function addRepo({ path }: { path: string }) {
  return lock(async () => {
    if (typeof path !== 'string' || !path.trim()) throw new HttpError(400, 'Path is required');
    const repo = await inspectRepo(path);
    const roots = await readOrSeed();
    const known = await Promise.all(roots.map(async (root) => ({ root, commonDir: await commonDirOf(root) })));
    const dupe = known.find((k) => k.commonDir === repo.commonDir);
    if (dupe) throw new HttpError(400, `Already watching ${basename(dupe.root)}`);
    await writeFile([...roots, repo.root]);
    return repo;
  });
}

export function removeRepo({ root }: { root: string }) {
  return lock(async () => {
    if (typeof root !== 'string' || !root) throw new HttpError(400, 'Root is required');
    const roots = await readOrSeed();
    const canonical = await realpath(root).catch(() => root);
    let found = false;
    const next: string[] = [];
    for (const entry of roots) {
      const resolved = await realpath(entry).catch(() => entry);
      if (resolved === canonical) found = true;
      else next.push(entry);
    }
    if (!found) throw new HttpError(400, 'That repo is not being watched');
    await writeFile(next);
    return next;
  });
}
