const QUERY = `query {
  viewer {
    assignedIssues(first: 100, filter: { state: { type: { nin: ["completed", "canceled", "duplicate"] } } }, orderBy: updatedAt) {
      nodes {
        identifier title url priority priorityLabel updatedAt
        state { name type position }
        team { key }
        cycle { number }
      }
    }
  }
}`;

const CLOSED_STATE_NAME = /duplicate|cancel/i;

export async function getAssignedIssues() {
  const key = process.env.LINEAR_API_KEY;
  if (!key) return { error: 'no_key' as const, issues: [] };
  const res = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: key },
    body: JSON.stringify({ query: QUERY }),
  });
  const body = await res.json();
  if (!res.ok || body.errors?.length) {
    const message = body.errors?.map((e: { message: string }) => e.message).join('; ') ?? res.statusText;
    return { error: message as string, issues: [] };
  }
  // Some teams file custom Duplicate or Cancelled states under another type.
  const issues = body.data.viewer.assignedIssues.nodes.filter(
    (issue: { state: { name: string } }) => !CLOSED_STATE_NAME.test(issue.state.name),
  );
  return { error: null, issues };
}
