import { expect, test } from 'bun:test';
import { parsePorcelain, worktreeFlags } from './porcelain';

const SAMPLE = `worktree /repos/app
HEAD aaaa
branch refs/heads/main

worktree /repos/app/.cursor/worktrees/PEN-1
HEAD bbbb
branch refs/heads/PEN-1
prunable gitdir file points to non-existent location

worktree /tmp/elsewhere
HEAD cccc
detached
locked build in progress
`;

test('parsePorcelain reads main, missing, and locked worktrees', () => {
  const trees = parsePorcelain(SAMPLE);
  expect(trees.map((w) => w.path)).toEqual(['/repos/app', '/repos/app/.cursor/worktrees/PEN-1', '/tmp/elsewhere']);
  expect(trees[0]).toMatchObject({ isMain: true, branch: 'main', prunable: false, locked: false });
  expect(trees[1]).toMatchObject({ isMain: false, branch: 'PEN-1', prunable: true, locked: false });
  expect(trees[2]).toMatchObject({ branch: null, locked: true, lockReason: 'build in progress' });
});

test('parsePorcelain ignores empty output', () => {
  expect(parsePorcelain('')).toEqual([]);
  expect(parsePorcelain('\n')).toEqual([]);
});

test('worktreeFlags sends merged and missing trees to the axe, and holds locked ones', () => {
  expect(worktreeFlags({ isMain: false, missing: false, locked: false, prState: 'MERGED' })).toEqual({
    reason: 'PR merged',
    stale: true,
    held: false,
  });
  expect(worktreeFlags({ isMain: false, missing: true, locked: false, prState: null }).stale).toBe(true);
  expect(worktreeFlags({ isMain: false, missing: false, locked: true, prState: 'MERGED' })).toMatchObject({
    stale: false,
    held: true,
  });
  expect(worktreeFlags({ isMain: true, missing: false, locked: false, prState: 'MERGED' }).stale).toBe(false);
  expect(worktreeFlags({ isMain: false, missing: false, locked: false, prState: 'OPEN' }).stale).toBe(false);
});
