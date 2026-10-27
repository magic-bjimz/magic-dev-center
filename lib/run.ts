const repoEnv = process.env.MDC_REPO;
if (!repoEnv?.startsWith('/')) throw new Error('MDC_REPO must be set to an absolute repo path in .env');
const toplevel = await run({ cmd: ['git', 'rev-parse', '--show-toplevel'], cwd: repoEnv });
if (toplevel.code !== 0) throw new Error(`MDC_REPO is not a git repo: ${repoEnv}`);

export const REPO_ROOT = toplevel.stdout.trim();

export async function run({ cmd, cwd = REPO_ROOT }: { cmd: string[]; cwd?: string }) {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}

export async function runOrThrow({ cmd, cwd }: { cmd: string[]; cwd?: string }) {
  const result = await run({ cmd, cwd });
  if (result.code !== 0) {
    throw new Error(`${cmd.join(' ')} failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout;
}
