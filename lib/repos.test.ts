import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { addRepo, expandHome, getRoots, inspectRepo, removeRepo } from './repos';

const project = join(import.meta.dir, '..');
let scratch: string | null = null;

afterEach(async () => {
  delete process.env.MDC_REPO;
  delete process.env.MDC_SETTINGS;
  if (scratch) await rm(scratch, { recursive: true, force: true });
  scratch = null;
});

async function tempSettings() {
  scratch = await mkdtemp(join(tmpdir(), 'lumber-bunz-'));
  process.env.MDC_SETTINGS = join(scratch, 'repos.json');
  delete process.env.MDC_REPO;
}

test('expandHome resolves a tilde', () => {
  const home = expandHome('~/work');
  expect(home.endsWith('/work')).toBe(true);
  expect(home.includes('~')).toBe(false);
  expect(expandHome('/already/absolute')).toBe('/already/absolute');
});

test('a repo is watched once, from its main checkout', async () => {
  await tempSettings();
  expect(await getRoots()).toEqual([]);
  await expect(addRepo({ path: 'not/absolute' })).rejects.toThrow('absolute');
  await expect(addRepo({ path: '/tmp/lumber-bunz-missing-path' })).rejects.toThrow('No such directory');

  const inspected = await inspectRepo(project);
  const added = await addRepo({ path: project });
  expect(added.root).toBe(inspected.root);
  expect(await getRoots()).toEqual([inspected.root]);
  await expect(addRepo({ path: inspected.root })).rejects.toThrow('Already watching');

  await removeRepo({ root: inspected.root });
  expect(await getRoots()).toEqual([]);
});

test('MDC_REPO seeds the list the first time the file is missing', async () => {
  await tempSettings();
  process.env.MDC_REPO = project;
  const inspected = await inspectRepo(project);
  expect(await getRoots()).toEqual([inspected.root]);
  await removeRepo({ root: inspected.root });
  process.env.MDC_REPO = project;
  expect(await getRoots()).toEqual([]);
});
