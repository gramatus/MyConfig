#!/usr/bin/env node
// Lists your open PRs by repo and by what each waits for, and the PRs waiting for your or your teams' review.
// Usage: my-prs

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

type CheckContext =
  | {
      __typename: 'CheckRun';
      name: string;
      status: string;
      conclusion: string | null;
      startedAt: string | null;
    }
  | {
      __typename: 'StatusContext';
      context: string;
      state: string;
      createdAt: string;
    };

type RequestedReviewer =
  | { __typename: 'User'; login: string }
  | { __typename: 'Team'; slug: string }
  | { __typename: 'Bot' | 'Mannequin' };

type PullRequest = {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  updatedAt: string;
  author: { __typename: string; login: string } | null;
  repository: {
    nameWithOwner: string;
    defaultBranchRef: { name: string } | null;
  };
  baseRefName: string;
  reviewRequests: {
    nodes: { requestedReviewer: RequestedReviewer | null }[];
  };
};

type AuthoredPullRequest = PullRequest & {
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  mergeStateStatus: string;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  commits: {
    nodes: {
      commit: {
        statusCheckRollup: { contexts: { nodes: CheckContext[] } } | null;
      };
    }[];
  };
};

// GitHub answers 502 when a page of 100 PRs with their check runs takes too long.
const SEARCH_PAGE_SIZE = 10;

const PR_FIELDS = `
  number title url isDraft updatedAt baseRefName
  author { __typename login }
  repository { nameWithOwner defaultBranchRef { name } }
  reviewRequests(first: 20) {
    nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug } } }
  }`;

const AUTHORED_PR_FIELDS = `${PR_FIELDS}
  mergeable mergeStateStatus reviewDecision
  commits(last: 1) {
    nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
      __typename
      ... on CheckRun { name status conclusion startedAt }
      ... on StatusContext { context state createdAt }
    } } } } }
  }`;

const searchQueryFor = (prFields: string) => `
query ($searchQuery: String!, $endCursor: String) {
  search(query: $searchQuery, type: ISSUE, first: ${SEARCH_PAGE_SIZE}, after: $endCursor) {
    nodes { ... on PullRequest { ${prFields} } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const AUTHORED_SEARCH = 'is:pr is:open archived:false author:@me';
const REVIEW_SEARCH =
  'is:pr is:open archived:false -is:draft review-requested:@me';

const FAILED_CHECK_RUN_CONCLUSIONS = new Set([
  'FAILURE',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
]);
const FAILED_STATUS_STATES = new Set(['FAILURE', 'ERROR']);
const PENDING_STATUS_STATES = new Set(['PENDING', 'EXPECTED']);

const runGh = async (args: string[]) => {
  try {
    const { stdout } = await promisify(execFile)('gh', args, {
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    console.error(
      `✗ gh ${args[0]} ${args[1]} failed${stderr ? `: ${stderr}` : ''}`,
    );
    process.exit(1);
  }
};

const searchPullRequests = async <Pr,>(
  searchQuery: string,
  prFields: string,
) => {
  const nodeLines = await runGh([
    'api',
    'graphql',
    '--paginate',
    '-f',
    `query=${searchQueryFor(prFields)}`,
    '-f',
    `searchQuery=${searchQuery}`,
    '--jq',
    '.data.search.nodes[]',
  ]);
  return nodeLines
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Pr);
};

const checkName = (context: CheckContext) =>
  context.__typename === 'CheckRun' ? context.name : context.context;

const checkStartedAt = (context: CheckContext) =>
  (context.__typename === 'CheckRun' ? context.startedAt : context.createdAt) ??
  '';

/** Keeps the most recent run of each check, so a failure an earlier re-run left behind does not count. */
const latestRunPerCheck = (contexts: CheckContext[]) => {
  const latestByName = new Map<string, CheckContext>();
  for (const context of contexts) {
    const seen = latestByName.get(checkName(context));
    if (!seen || checkStartedAt(context) > checkStartedAt(seen)) {
      latestByName.set(checkName(context), context);
    }
  }
  return [...latestByName.values()];
};

const isFailedCheck = (context: CheckContext) =>
  context.__typename === 'CheckRun'
    ? context.status === 'COMPLETED' &&
      FAILED_CHECK_RUN_CONCLUSIONS.has(context.conclusion ?? '')
    : FAILED_STATUS_STATES.has(context.state);

const isPendingCheck = (context: CheckContext) =>
  context.__typename === 'CheckRun'
    ? context.status !== 'COMPLETED'
    : PENDING_STATUS_STATES.has(context.state);

const headCommitChecks = (pr: AuthoredPullRequest) =>
  latestRunPerCheck(
    pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [],
  );

type AuthoredPrStage = 'needsAction' | 'ready' | 'waiting' | 'draft';

const authoredPrStage = (pr: AuthoredPullRequest) => {
  if (pr.isDraft) {
    return { stage: 'draft' as AuthoredPrStage, reasons: [] };
  }

  const checks = headCommitChecks(pr);
  const failedCheckNames = checks.filter(isFailedCheck).map(checkName);
  const actionReasons = [
    ...(pr.mergeable === 'CONFLICTING' ? ['merge conflicts'] : []),
    ...(failedCheckNames.length > 0
      ? [`failing: ${failedCheckNames.join(', ')}`]
      : []),
    ...(pr.reviewDecision === 'CHANGES_REQUESTED' ? ['changes requested'] : []),
    ...(pr.mergeStateStatus === 'BEHIND' ? ['behind its base'] : []),
  ];
  if (actionReasons.length > 0) {
    return { stage: 'needsAction' as AuthoredPrStage, reasons: actionReasons };
  }

  if (checks.some(isPendingCheck)) {
    return { stage: 'waiting' as AuthoredPrStage, reasons: ['checks running'] };
  }
  if (pr.mergeStateStatus === 'CLEAN' || pr.mergeStateStatus === 'HAS_HOOKS') {
    return { stage: 'ready' as AuthoredPrStage, reasons: [] };
  }
  if (pr.reviewDecision === 'REVIEW_REQUIRED') {
    return { stage: 'waiting' as AuthoredPrStage, reasons: ['review'] };
  }
  return {
    stage: 'waiting' as AuthoredPrStage,
    reasons: [`merge state ${pr.mergeStateStatus.toLowerCase()}`],
  };
};

const reviewerLabel = (reviewer: RequestedReviewer | null, viewer: string) => {
  if (reviewer?.__typename === 'User') {
    return reviewer.login === viewer ? 'you' : undefined;
  }
  return reviewer?.__typename === 'Team' ? `@${reviewer.slug}` : undefined;
};

const isRequestedFromViewer = (pr: PullRequest, viewer: string) =>
  pr.reviewRequests.nodes.some(
    ({ requestedReviewer }) =>
      reviewerLabel(requestedReviewer, viewer) === 'you',
  );

const teamLabels = (pr: PullRequest, viewer: string) =>
  pr.reviewRequests.nodes
    .map(({ requestedReviewer }) => reviewerLabel(requestedReviewer, viewer))
    .filter((label) => label?.startsWith('@'));

const terminalLink = (text: string, url: string) =>
  process.stdout.isTTY ? `\u001b]8;;${url}\u0007${text}\u001b]8;;\u0007` : text;

const DAY_MS = 24 * 60 * 60 * 1000;

const updatedAgo = (pr: PullRequest) => {
  const days = Math.floor((Date.now() - Date.parse(pr.updatedAt)) / DAY_MS);
  return days === 0 ? 'updated today' : `updated ${days}d ago`;
};

const prLine = (pr: PullRequest, notes: (string | undefined)[]) => {
  const reference = `${pr.repository.nameWithOwner}#${pr.number}`;
  const stackedOn =
    pr.baseRefName !== pr.repository.defaultBranchRef?.name
      ? `on ${pr.baseRefName}`
      : undefined;
  const allNotes = [...notes, stackedOn, updatedAgo(pr)]
    .filter(Boolean)
    .join(' · ');
  return `  ${terminalLink(reference, pr.url)}  ${pr.title}\n      ${allNotes}`;
};

const printSection = (heading: string, lines: string[]) => {
  console.log(`\n${heading} (${lines.length})`);
  for (const line of lines) {
    console.log(line);
  }
};

const byNewestUpdate = (a: PullRequest, b: PullRequest) =>
  b.updatedAt.localeCompare(a.updatedAt);

const [viewerLogin, authoredPrs, reviewRequestedPrs] = await Promise.all([
  runGh(['api', 'user', '--jq', '.login']),
  searchPullRequests<AuthoredPullRequest>(AUTHORED_SEARCH, AUTHORED_PR_FIELDS),
  searchPullRequests<PullRequest>(REVIEW_SEARCH, PR_FIELDS),
]);
authoredPrs.sort(byNewestUpdate);

const countByRepo = new Map<string, number>();
for (const pr of authoredPrs) {
  const repo = pr.repository.nameWithOwner;
  countByRepo.set(repo, (countByRepo.get(repo) ?? 0) + 1);
}

const repoWidth = Math.max(0, ...[...countByRepo.keys()].map((r) => r.length));
console.log(
  `Your open PRs: ${authoredPrs.length} in ${countByRepo.size} repositories`,
);
for (const [repo, count] of [...countByRepo].toSorted(
  ([, a], [, b]) => b - a,
)) {
  console.log(`  ${repo.padEnd(repoWidth)}  ${count}`);
}

const stagedPrs = authoredPrs.map((pr) => ({ pr, ...authoredPrStage(pr) }));
const linesForStage = (stage: AuthoredPrStage) =>
  stagedPrs
    .filter((staged) => staged.stage === stage)
    .map(({ pr, reasons }) => prLine(pr, reasons));

printSection('Needs action', linesForStage('needsAction'));
printSection('Ready to merge', linesForStage('ready'));
printSection('Waiting for review or checks', linesForStage('waiting'));
printSection('Your drafts', linesForStage('draft'));

const reviewPrs = reviewRequestedPrs
  .filter((pr) => pr.author?.__typename !== 'Bot')
  .toSorted(byNewestUpdate);
const authorNote = (pr: PullRequest) => `by ${pr.author?.login ?? 'ghost'}`;

printSection(
  'Needs your review',
  reviewPrs
    .filter((pr) => isRequestedFromViewer(pr, viewerLogin))
    .map((pr) => prLine(pr, [authorNote(pr)])),
);
printSection(
  "Needs your teams' review",
  reviewPrs
    .filter((pr) => !isRequestedFromViewer(pr, viewerLogin))
    .map((pr) => prLine(pr, [authorNote(pr), ...teamLabels(pr, viewerLogin)])),
);
