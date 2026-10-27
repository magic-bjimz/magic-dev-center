import { runOrThrow } from './run';

let repoSlug: string | undefined;
let viewerLogin: string | undefined;

export async function getViewerLogin() {
  viewerLogin ??= (await runOrThrow({ cmd: ['gh', 'api', 'user', '-q', '.login'] })).trim();
  return viewerLogin;
}

async function getRepoSlug() {
  repoSlug ??= (await runOrThrow({ cmd: ['gh', 'repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'] })).trim();
  return repoSlug;
}

async function graphql({ query }: { query: string }) {
  const out = await runOrThrow({ cmd: ['gh', 'api', 'graphql', '-f', `query=${query}`] });
  const parsed = JSON.parse(out);
  if (parsed.errors?.length) throw new Error(parsed.errors.map((e: { message: string }) => e.message).join('; '));
  return parsed.data;
}

const PR_FIELDS = `
  number title url isDraft headRefName reviewDecision mergeable updatedAt state
  author { login }
  latestReviews(first: 30) { nodes { author { login } state submittedAt } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  timelineItems(itemTypes: [DEPLOYED_EVENT], last: 5) {
    nodes { ... on DeployedEvent { deployment { environment latestStatus { environmentUrl state } } } }
  }
`;

type RawPr = {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  headRefName: string;
  reviewDecision: string | null;
  mergeable: string;
  updatedAt: string;
  state: string;
  author: { login: string } | null;
  latestReviews: { nodes: { author: { login: string } | null; state: string; submittedAt: string }[] };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
  timelineItems: {
    nodes: { deployment: { environment: string; latestStatus: { environmentUrl: string; state: string } | null } }[];
  };
};

function previewUrl({ pr }: { pr: RawPr }) {
  const deployments = pr.timelineItems.nodes
    .map((n) => n.deployment)
    .filter((d) => d?.latestStatus?.state === 'SUCCESS' && d.latestStatus.environmentUrl);
  const app = deployments.findLast((d) => /magicschoolai$/i.test(d.environment)) ?? deployments.at(-1);
  return app?.latestStatus?.environmentUrl ?? null;
}

function shapePr({ pr, viewer }: { pr: RawPr; viewer: string }) {
  const myReview = pr.latestReviews.nodes.find((r) => r.author?.login === viewer);
  return {
    myReview: myReview ? { state: myReview.state, submittedAt: myReview.submittedAt } : null,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    isDraft: pr.isDraft,
    branch: pr.headRefName,
    reviewDecision: pr.reviewDecision,
    mergeable: pr.mergeable,
    updatedAt: pr.updatedAt,
    state: pr.state,
    author: pr.author?.login ?? 'ghost',
    ci: pr.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
    previewUrl: previewUrl({ pr }),
  };
}

export async function getPrs({ pinned }: { pinned: number[] }) {
  const [slug, viewer] = await Promise.all([getRepoSlug(), getViewerLogin()]);
  const [owner, name] = slug.split('/');
  const pinnedFields = pinned.map((n) => `p${n}: pullRequest(number: ${n}) { ${PR_FIELDS} }`).join('\n');
  const repoBlock = pinned.length ? `repo: repository(owner: "${owner}", name: "${name}") { ${pinnedFields} }` : '';
  const data = await graphql({
    query: `query {
      mine: search(query: "repo:${slug} is:pr is:open author:@me", type: ISSUE, first: 50) { nodes { ... on PullRequest { ${PR_FIELDS} } } }
      review: search(query: "repo:${slug} is:pr is:open review-requested:@me", type: ISSUE, first: 50) { nodes { ... on PullRequest { ${PR_FIELDS} } } }
      reviewed: search(query: "repo:${slug} is:pr is:open reviewed-by:@me -author:@me sort:updated-desc", type: ISSUE, first: 50) { nodes { ... on PullRequest { ${PR_FIELDS} } } }
      ${repoBlock}
    }`,
  });
  const shape = (prs: RawPr[]) => prs.map((pr) => shapePr({ pr, viewer }));
  return {
    mine: shape(data.mine.nodes),
    review: shape(data.review.nodes),
    reviewed: shape(data.reviewed.nodes),
    pinned: shape(pinned.map((n) => data.repo?.[`p${n}`]).filter(Boolean)),
  };
}

export async function searchPrs({ q }: { q: string }) {
  const slug = await getRepoSlug();
  const safe = q.replace(/["\\]/g, ' ').trim();
  const data = await graphql({
    query: `query { s: search(query: "repo:${slug} is:pr is:open ${safe}", type: ISSUE, first: 20) {
      nodes { ... on PullRequest { number title url author { login } isDraft } } } }`,
  });
  return (data.s.nodes as { number: number; title: string; url: string; author: { login: string } | null; isDraft: boolean }[]).map(
    (pr) => ({ number: pr.number, title: pr.title, url: pr.url, author: pr.author?.login ?? 'ghost', isDraft: pr.isDraft }),
  );
}

export async function getPrStateByBranch({ branches }: { branches: string[] }) {
  if (!branches.length) return {};
  const slug = await getRepoSlug();
  const [owner, name] = slug.split('/');
  const fields = branches
    .map(
      (b, i) =>
        `b${i}: pullRequests(headRefName: ${JSON.stringify(b)}, first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number state url } }`,
    )
    .join('\n');
  const data = await graphql({ query: `query { repo: repository(owner: "${owner}", name: "${name}") { ${fields} } }` });
  const result: Record<string, { number: number; state: string; url: string } | null> = {};
  branches.forEach((b, i) => {
    result[b] = data.repo[`b${i}`].nodes[0] ?? null;
  });
  return result;
}
