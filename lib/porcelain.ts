export type RawWorktree = {
  path: string;
  head: string;
  branch: string | null;
  prunable: boolean;
  locked: boolean;
  lockReason: string | null;
  isMain: boolean;
};

// `git worktree list --porcelain` splits records with a blank line. The first record is the main checkout.
export function parsePorcelain(text: string): RawWorktree[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  return trimmed
    .split(/\n\n+/)
    .map((block, i): RawWorktree | null => {
      const lines = block.split('\n');
      const value = (key: string) => {
        const line = lines.find((l) => l === key || l.startsWith(`${key} `));
        if (line === undefined) return null;
        return line.length > key.length + 1 ? line.slice(key.length + 1) : '';
      };
      const path = value('worktree');
      if (!path) return null;
      const branchRef = value('branch');
      const locked = value('locked');
      return {
        path,
        head: value('HEAD') ?? '',
        branch: branchRef ? branchRef.replace(/^refs\/heads\//, '') : null,
        prunable: value('prunable') !== null,
        locked: locked !== null,
        lockReason: locked || null,
        isMain: i === 0,
      };
    })
    .filter((w): w is RawWorktree => w !== null);
}

// `stale` is the auto-prune set. Locked trees stay out of it even when the PR is done.
export function worktreeFlags({
  isMain,
  missing,
  locked,
  prState,
}: {
  isMain: boolean;
  missing: boolean;
  locked: boolean;
  prState: string | null;
}) {
  const reason = missing ? 'directory missing' : prState === 'MERGED' ? 'PR merged' : prState === 'CLOSED' ? 'PR closed' : null;
  const wouldFell = !isMain && reason !== null;
  return { reason, stale: wouldFell && !locked, held: wouldFell && locked };
}
