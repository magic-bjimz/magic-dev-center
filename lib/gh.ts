import { runOrThrow } from './run';

export type PrRef = { number: number; state: string; url: string };

const SLUG = /^[\w.-]+\/[\w.-]+$/;
const slugs = new Map<string, string>();

async function repoSlug({ cwd }: { cwd: string }) {
  const cached = slugs.get(cwd);
  if (cached) return cached;
  const url = (await runOrThrow({ cmd: ['git', 'remote', 'get-url', 'origin'], cwd })).trim();
  const match = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!match) throw new Error(`origin is not a GitHub repo: ${url}`);
  const slug = `${match[1]}/${match[2]}`;
  if (!SLUG.test(slug)) throw new Error(`unexpected GitHub repo name: ${slug}`);
  slugs.set(cwd, slug);
  return slug;
}

async function graphql({ query }: { query: string }) {
  const out = await runOrThrow({ cmd: ['gh', 'api', 'graphql', '-f', `query=${query}`] });
  const parsed = JSON.parse(out);
  if (parsed.errors?.length) throw new Error(parsed.errors.map((e: { message: string }) => e.message).join('; '));
  return parsed.data;
}

export async function getPrStateByBranch({ cwd, branches }: { cwd: string; branches: string[] }) {
  const result: Record<string, PrRef | null> = {};
  if (!branches.length) return result;
  const slug = await repoSlug({ cwd });
  const [owner, name] = slug.split('/');
  const fields = branches
    .map(
      (b, i) =>
        `b${i}: pullRequests(headRefName: ${JSON.stringify(b)}, first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number state url } }`,
    )
    .join('\n');
  const data = await graphql({ query: `query { repo: repository(owner: "${owner}", name: "${name}") { ${fields} } }` });
  if (!data.repo) throw new Error(`GitHub repo ${slug} not found`);
  branches.forEach((b, i) => {
    result[b] = data.repo[`b${i}`].nodes[0] ?? null;
  });
  return result;
}

// Branch name and commit, in one request. A commit GitHub has never seen comes back
// as a null object, so a rewritten local history matches nothing and stays off the prune list.
export async function getPrMatches({ cwd, branches, shas }: { cwd: string; branches: string[]; shas: string[] }) {
  const byBranch: Record<string, PrRef | null> = {};
  const byCommit: Record<string, PrRef[]> = {};
  if (!branches.length && !shas.length) return { byBranch, byCommit };
  const slug = await repoSlug({ cwd });
  const [owner, name] = slug.split('/');
  const branchFields = branches
    .map(
      (b, i) =>
        `b${i}: pullRequests(headRefName: ${JSON.stringify(b)}, first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number state url } }`,
    )
    .join('\n');
  const commitFields = shas
    .map(
      (sha, i) =>
        `c${i}: object(oid: ${JSON.stringify(sha)}) { ... on Commit { associatedPullRequests(first: 10) { nodes { number state url } } } }`,
    )
    .join('\n');
  const data = await graphql({
    query: `query { repo: repository(owner: "${owner}", name: "${name}") { ${branchFields}\n${commitFields} } }`,
  });
  if (!data.repo) throw new Error(`GitHub repo ${slug} not found`);
  branches.forEach((b, i) => {
    byBranch[b] = data.repo[`b${i}`]?.nodes[0] ?? null;
  });
  shas.forEach((sha, i) => {
    byCommit[sha] = data.repo[`c${i}`]?.associatedPullRequests?.nodes ?? [];
  });
  return { byBranch, byCommit };
}
