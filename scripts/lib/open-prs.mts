// Fetches your open PRs and the PRs waiting for your review, and sorts each by what it waits for.

import { cachedFetch } from './cache.mts';
import { fetchViewerLogin, runGh } from './github-api.mts';
import { mapWithConcurrency, type Style } from './run-log.mts';

export type CheckContext =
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

export type RequestedReviewer =
  | { __typename: 'User'; login: string }
  | { __typename: 'Team'; slug: string }
  | { __typename: 'Bot' | 'Mannequin' };

export type PullRequest = {
  id: string;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  /** Missing from copies cached before the field was fetched. */
  createdAt?: string;
  updatedAt: string;
  baseRefName: string;
  author: { __typename: string; login: string } | null;
  repository: {
    nameWithOwner: string;
    defaultBranchRef: { name: string } | null;
  };
};

type ReviewRequests = {
  reviewRequests: {
    nodes: { requestedReviewer: RequestedReviewer | null }[];
  };
};

type PrStatus = {
  id: string;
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

export type AuthoredPr = PullRequest & PrStatus;
export type ReviewRequestedPr = PullRequest & ReviewRequests & PrStatus;

export type ReviewedPr = PullRequest & {
  headRefOid: string;
  reviews: {
    nodes: {
      state: string;
      submittedAt: string | null;
      author: { login: string } | null;
      commit: { oid: string } | null;
    }[];
  };
};

const PR_LIST_FIELDS = `
  id number title url isDraft createdAt updatedAt baseRefName
  author { __typename login }
  repository { nameWithOwner defaultBranchRef { name } }`;

const REVIEW_REQUEST_FIELDS = `${PR_LIST_FIELDS}
  reviewRequests(first: 20) {
    nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug } } }
  }`;

const REVIEWED_FIELDS = `${PR_LIST_FIELDS}
  headRefOid
  reviews(last: 50) { nodes { state submittedAt author { login } commit { oid } } }`;

const PR_STATUS_FIELDS = `
  id mergeable mergeStateStatus reviewDecision
  commits(last: 1) {
    nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
      __typename
      ... on CheckRun { name status conclusion startedAt }
      ... on StatusContext { context state createdAt }
    } } } } }
  }`;

const searchQueryFor = (prFields: string) => `
query ($searchQuery: String!, $endCursor: String) {
  search(query: $searchQuery, type: ISSUE, first: 100, after: $endCursor) {
    nodes { ... on PullRequest { ${prFields} } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const statusQueryFor = (ids: string[]) =>
  `query { nodes(ids: ${JSON.stringify(ids)}) { ... on PullRequest { ${PR_STATUS_FIELDS} } } }`;

// GitHub answers 502 when one query asks for the check runs of many more PRs than this.
const STATUS_BATCH_SIZE = 10;
const STATUS_CONCURRENCY = 6;

const AUTHORED_SEARCH = 'is:pr is:open archived:false author:@me';
const REVIEW_SEARCH =
  'is:pr is:open archived:false -is:draft review-requested:@me';
const REVIEWED_SEARCH =
  'is:pr is:open archived:false reviewed-by:@me -author:@me -review-requested:@me';

const OPEN_PRS_CACHE_KEY = 'open-prs';
const OPEN_PRS_MAX_AGE_MS = 30 * 60 * 1000;

const FAILED_CHECK_RUN_CONCLUSIONS = new Set([
  'FAILURE',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
]);
const FAILED_STATUS_STATES = new Set(['FAILURE', 'ERROR']);
const PENDING_STATUS_STATES = new Set(['PENDING', 'EXPECTED']);

const DAY_MS = 24 * 60 * 60 * 1000;
export const STALE_AFTER_DAYS = 14;

export const STAGES = {
  needsAction: { heading: 'Needs a look', marker: '✗', style: 'red' },
  ready: { heading: 'Ready to merge', marker: '✓', style: 'green' },
  waiting: {
    heading: 'Waiting for review or checks',
    marker: '◷',
    style: 'yellow',
  },
  draft: { heading: 'Your drafts', marker: '○', style: 'gray' },
} as const satisfies Record<
  string,
  { heading: string; marker: string; style: Style }
>;

export type Stage = keyof typeof STAGES;
export const STAGE_ORDER = Object.keys(STAGES) as Stage[];

export const PROBLEMS = {
  failingChecks: 'Failing checks',
  conflicts: 'Merge conflicts',
  changesRequested: 'Changes requested',
  behind: 'Behind its base',
} as const;

export type Problem = keyof typeof PROBLEMS;

export const REVIEW_MARKER = { marker: '●', style: 'cyan' } as const;
export const RE_REVIEW_MARKER = { marker: '↻', style: 'yellow' } as const;

export type StagedPr = {
  pr: PullRequest;
  stage: Stage;
  problems: Problem[];
  reasons: string[];
};

export type ReviewPr = {
  pr: PullRequest;
  teams: string[];
  isRequestedFromViewer: boolean;
  isReviewableNow: boolean;
  reasons: string[];
};

export type ReReviewPr = {
  pr: PullRequest;
  reviewState: string;
  reviewedAt: string;
};

export type OpenPrs = {
  fetchedAt: string;
  viewerLogin: string;
  authored: StagedPr[];
  reviewRequests: ReviewPr[];
  updatedSinceReview: ReReviewPr[];
  botReviewCount: number;
};

type OpenPrsDownload = {
  viewerLogin: string;
  authored: AuthoredPr[];
  reviewRequested: ReviewRequestedPr[];
  /** Missing from copies cached before the re-review search was added. */
  reviewed?: ReviewedPr[];
  botReviewCount: number;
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

const fetchStatusBatch = async (ids: string[]) => {
  const output = await runGh([
    'api',
    'graphql',
    '-f',
    `query=${statusQueryFor(ids)}`,
  ]);
  return (JSON.parse(output) as { data: { nodes: PrStatus[] } }).data.nodes;
};

const inBatches = <Item,>(items: Item[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );

/** Fetches the merge state and head-commit checks of each PR, reporting how many have arrived. */
const fetchStatuses = async (
  prs: PullRequest[],
  onProgress: (fetched: number) => void,
) => {
  let fetched = 0;
  const batches = await mapWithConcurrency(
    inBatches(
      prs.map((pr) => pr.id),
      STATUS_BATCH_SIZE,
    ),
    STATUS_CONCURRENCY,
    async (ids) => {
      const statuses = await fetchStatusBatch(ids);
      fetched += ids.length;
      onProgress(fetched);
      return statuses;
    },
  );
  return new Map(batches.flat().map((status) => [status.id, status]));
};

const withStatus = <Pr extends PullRequest>(
  prs: Pr[],
  statuses: Map<string, PrStatus>,
) =>
  prs.flatMap((pr) => {
    const status = statuses.get(pr.id);
    return status ? [{ ...pr, ...status }] : [];
  });

const downloadOpenPrs = async (
  onProgress: (status: string) => void,
): Promise<OpenPrsDownload> => {
  onProgress('Searching your PRs and review requests');
  const [viewerLogin, listedPrs, reviewRequestedPrs, reviewed] =
    await Promise.all([
      fetchViewerLogin(),
      searchPullRequests<PullRequest>(AUTHORED_SEARCH, PR_LIST_FIELDS),
      searchPullRequests<PullRequest & ReviewRequests>(
        REVIEW_SEARCH,
        REVIEW_REQUEST_FIELDS,
      ),
      searchPullRequests<ReviewedPr>(REVIEWED_SEARCH, REVIEWED_FIELDS),
    ]);

  const humanReviewPrs = reviewRequestedPrs.filter(
    (pr) => pr.author?.__typename !== 'Bot',
  );
  const statusPrs = [...listedPrs, ...humanReviewPrs];
  const statuses = await fetchStatuses(statusPrs, (fetched) =>
    onProgress(`Reading checks · ${fetched} of ${statusPrs.length} PRs`),
  );
  return {
    viewerLogin,
    authored: withStatus(listedPrs, statuses),
    reviewRequested: withStatus(humanReviewPrs, statuses),
    reviewed,
    botReviewCount: reviewRequestedPrs.length - humanReviewPrs.length,
  };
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

const headCommitChecks = (pr: PrStatus) =>
  latestRunPerCheck(
    pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [],
  );

const problemsOf = (pr: PrStatus, failedCheckNames: string[]) => {
  const problems: Problem[] = [];
  if (failedCheckNames.length > 0) {
    problems.push('failingChecks');
  }
  if (pr.mergeable === 'CONFLICTING') {
    problems.push('conflicts');
  }
  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    problems.push('changesRequested');
  }
  if (pr.mergeStateStatus === 'BEHIND') {
    problems.push('behind');
  }
  return problems;
};

const problemReasons = (problems: Problem[], failedCheckNames: string[]) =>
  problems.map((problem) =>
    problem === 'failingChecks'
      ? `failing: ${failedCheckNames.join(', ')}`
      : PROBLEMS[problem].toLowerCase(),
  );

export const stagePr = (pr: AuthoredPr): StagedPr => {
  if (pr.isDraft) {
    return { pr, stage: 'draft', problems: [], reasons: [] };
  }

  const checks = headCommitChecks(pr);
  const failedCheckNames = checks.filter(isFailedCheck).map(checkName);
  const problems = problemsOf(pr, failedCheckNames);
  if (problems.length > 0) {
    return {
      pr,
      stage: 'needsAction',
      problems,
      reasons: problemReasons(problems, failedCheckNames),
    };
  }

  const waiting = (reason: string): StagedPr => ({
    pr,
    stage: 'waiting',
    problems: [],
    reasons: [reason],
  });
  if (checks.some(isPendingCheck)) {
    return waiting('checks running');
  }
  if (pr.mergeStateStatus === 'CLEAN' || pr.mergeStateStatus === 'HAS_HOOKS') {
    return { pr, stage: 'ready', problems: [], reasons: [] };
  }
  if (pr.reviewDecision === 'REVIEW_REQUIRED') {
    return waiting('review');
  }
  return waiting(`merge state ${pr.mergeStateStatus.toLowerCase()}`);
};

const requestedFromViewer = (pr: ReviewRequestedPr, viewerLogin: string) =>
  pr.reviewRequests.nodes.some(
    ({ requestedReviewer }) =>
      requestedReviewer?.__typename === 'User' &&
      requestedReviewer.login === viewerLogin,
  );

const requestedTeams = (pr: ReviewRequestedPr) =>
  pr.reviewRequests.nodes.flatMap(({ requestedReviewer }) =>
    requestedReviewer?.__typename === 'Team'
      ? [`@${requestedReviewer.slug}`]
      : [],
  );

/** Marks a review request reviewable now when its checks have finished green and it merges cleanly. */
export const classifyReviewRequest = (
  pr: ReviewRequestedPr,
  viewerLogin: string,
): ReviewPr => {
  const checks = headCommitChecks(pr);
  const failedCheckNames = checks.filter(isFailedCheck).map(checkName);
  const reasons = [
    ...(failedCheckNames.length > 0
      ? [`failing: ${failedCheckNames.join(', ')}`]
      : []),
    ...(checks.some(isPendingCheck) ? ['checks running'] : []),
    ...(pr.mergeable === 'CONFLICTING' ? ['merge conflicts'] : []),
  ];
  return {
    pr,
    teams: requestedTeams(pr),
    isRequestedFromViewer: requestedFromViewer(pr, viewerLogin),
    isReviewableNow: reasons.length === 0,
    reasons,
  };
};

/** Returns the PR with your latest submitted review where commits have landed since it, and otherwise undefined. */
export const updatedSinceReview = (
  pr: ReviewedPr,
  viewerLogin: string,
): ReReviewPr | undefined => {
  const latest = pr.reviews.nodes
    .filter(
      (review) =>
        review.author?.login === viewerLogin &&
        review.state !== 'PENDING' &&
        review.submittedAt &&
        review.commit,
    )
    .at(-1);
  if (!latest?.submittedAt || latest.commit?.oid === pr.headRefOid) {
    return undefined;
  }
  return {
    pr,
    reviewState: latest.state.toLowerCase().replaceAll('_', ' '),
    reviewedAt: latest.submittedAt,
  };
};

export const byNewestUpdate = (a: PullRequest, b: PullRequest) =>
  b.updatedAt.localeCompare(a.updatedAt);

export const daysSince = (time: string) =>
  Math.floor((Date.now() - Date.parse(time)) / DAY_MS);

export const daysSinceUpdate = (pr: PullRequest) => daysSince(pr.updatedAt);

export const isStale = (pr: PullRequest) =>
  daysSinceUpdate(pr) >= STALE_AFTER_DAYS;

/** Returns how many days the longest-open PR has been open, or undefined where none carries its creation time. */
export const oldestOpenDays = (prs: PullRequest[]) => {
  const ages = prs.flatMap((pr) =>
    pr.createdAt ? [daysSince(pr.createdAt)] : [],
  );
  return ages.length > 0 ? Math.max(...ages) : undefined;
};

/** Loads your open PRs and review requests, from a cache younger than half an hour unless `refresh` is set. */
export const loadOpenPrs = async (
  onProgress: (status: string) => void,
  { refresh = false } = {},
): Promise<OpenPrs> => {
  const { fetchedAt, data } = await cachedFetch(
    OPEN_PRS_CACHE_KEY,
    () => downloadOpenPrs(onProgress),
    {
      refresh,
      isFresh: (cachedAt) =>
        Date.now() - cachedAt.getTime() < OPEN_PRS_MAX_AGE_MS,
    },
  );
  return {
    fetchedAt,
    viewerLogin: data.viewerLogin,
    authored: data.authored.toSorted(byNewestUpdate).map((pr) => stagePr(pr)),
    reviewRequests: data.reviewRequested
      .toSorted(byNewestUpdate)
      .map((pr) => classifyReviewRequest(pr, data.viewerLogin)),
    updatedSinceReview: (data.reviewed ?? [])
      .toSorted(byNewestUpdate)
      .flatMap((pr) => updatedSinceReview(pr, data.viewerLogin) ?? []),
    botReviewCount: data.botReviewCount,
  };
};
