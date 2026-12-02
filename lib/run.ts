export async function run({ cmd, cwd }: { cmd: string[]; cwd?: string }) {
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
