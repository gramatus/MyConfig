#!/usr/bin/env node
// Lists your open PRs by repo and by what each waits for, and the PRs waiting for your or your teams' review.
// Usage: my-prs [--by-repo] [-i | --interactive]

import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';

import {
  done,
  failed,
  heading,
  link,
  mapWithConcurrency,
  paint,
  step,
  type Style,
  table,
  terminalWidth,
  truncate,
} from './lib/run-log.mts';

const USAGE = `Usage: my-prs [--by-repo] [-i | --interactive]

  --by-repo         list your PRs under each repository, the busiest first
  -i, --interactive pick a PR by typing part of it, and open it in the browser`;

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
  id: string;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  updatedAt: string;
  baseRefName: string;
  author: { __typename: string; login: string } | null;
  repository: {
    nameWithOwner: string;
    defaultBranchRef: { name: string } | null;
  };
};

type ReviewRequestedPr = PullRequest & {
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

type AuthoredPr = PullRequest & PrStatus;

const PR_LIST_FIELDS = `
  id number title url isDraft updatedAt baseRefName
  author { __typename login }
  repository { nameWithOwner defaultBranchRef { name } }`;

const REVIEW_REQUEST_FIELDS = `${PR_LIST_FIELDS}
  reviewRequests(first: 20) {
    nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug } } }
  }`;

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
const GH_ATTEMPTS = 3;

const AUTHORED_SEARCH = 'is:pr is:open archived:false author:@me';
const REVIEW_SEARCH =
  'is:pr is:open archived:false -is:draft review-requested:@me';
const HOME_OWNER = 'helse-sorost';

const FAILED_CHECK_RUN_CONCLUSIONS = new Set([
  'FAILURE',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
]);
const FAILED_STATUS_STATES = new Set(['FAILURE', 'ERROR']);
const PENDING_STATUS_STATES = new Set(['PENDING', 'EXPECTED']);

const STAGES = {
  needsAction: { heading: 'Needs action', marker: '✗', style: 'red' },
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

type Stage = keyof typeof STAGES;
const STAGE_ORDER = Object.keys(STAGES) as Stage[];

const REVIEW_MARKER = { marker: '●', style: 'cyan' } as const;

const runGhOnce = async (args: string[]) => {
  try {
    const { stdout } = await promisify(execFile)('gh', args, {
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(
      `gh ${args[0]} ${args[1]} failed${stderr ? `: ${stderr}` : ''}`,
    );
  }
};

/** Runs gh, and tries again where GitHub answers a large query with a 502 or an HTML error page. */
const runGh = async (args: string[]) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await runGhOnce(args);
    } catch (error) {
      if (attempt >= GH_ATTEMPTS) {
        throw error;
      }
    }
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

const headCommitChecks = (pr: AuthoredPr) =>
  latestRunPerCheck(
    pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [],
  );

const stageOf = (pr: AuthoredPr): { stage: Stage; reasons: string[] } => {
  if (pr.isDraft) {
    return { stage: 'draft', reasons: [] };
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
    return { stage: 'needsAction', reasons: actionReasons };
  }

  if (checks.some(isPendingCheck)) {
    return { stage: 'waiting', reasons: ['checks running'] };
  }
  if (pr.mergeStateStatus === 'CLEAN' || pr.mergeStateStatus === 'HAS_HOOKS') {
    return { stage: 'ready', reasons: [] };
  }
  if (pr.reviewDecision === 'REVIEW_REQUIRED') {
    return { stage: 'waiting', reasons: ['review'] };
  }
  return {
    stage: 'waiting',
    reasons: [`merge state ${pr.mergeStateStatus.toLowerCase()}`],
  };
};

const reviewerLabel = (reviewer: RequestedReviewer | null, viewer: string) => {
  if (reviewer?.__typename === 'User') {
    return reviewer.login === viewer ? 'you' : undefined;
  }
  return reviewer?.__typename === 'Team' ? `@${reviewer.slug}` : undefined;
};

const isRequestedFromViewer = (pr: ReviewRequestedPr, viewer: string) =>
  pr.reviewRequests.nodes.some(
    ({ requestedReviewer }) =>
      reviewerLabel(requestedReviewer, viewer) === 'you',
  );

const teamLabels = (pr: ReviewRequestedPr, viewer: string) =>
  pr.reviewRequests.nodes
    .map(({ requestedReviewer }) => reviewerLabel(requestedReviewer, viewer))
    .filter((label): label is string => Boolean(label?.startsWith('@')));

const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_AFTER_DAYS = 14;
const ABANDONED_AFTER_DAYS = 90;

const daysSinceUpdate = (pr: PullRequest) =>
  Math.floor((Date.now() - Date.parse(pr.updatedAt)) / DAY_MS);

const updatedAgo = (pr: PullRequest) => {
  const days = daysSinceUpdate(pr);
  const text = days === 0 ? 'updated today' : `updated ${days}d ago`;
  if (days >= ABANDONED_AFTER_DAYS) {
    return paint('red', text);
  }
  return days >= STALE_AFTER_DAYS ? paint('yellow', text) : paint('dim', text);
};

const repoLabel = (pr: PullRequest) => {
  const [owner, name] = pr.repository.nameWithOwner.split('/');
  return owner === HOME_OWNER ? name : pr.repository.nameWithOwner;
};

const stackedOn = (pr: PullRequest) =>
  pr.baseRefName !== pr.repository.defaultBranchRef?.name
    ? paint('blue', `on ${pr.baseRefName}`)
    : undefined;

type Marker = { marker: string; style: Style };

/** Writes a PR as a marked title line and a dimmed line of notes, cut to the terminal's width. */
const printPr = (
  pr: PullRequest,
  marker: Marker,
  notes: (string | undefined)[],
  withRepo = true,
) => {
  const reference = withRepo
    ? `${repoLabel(pr)}#${pr.number}`
    : `#${pr.number}`;
  const titleWidth = terminalWidth() - reference.length - 6;
  console.log(
    `  ${paint(marker.style, marker.marker)} ${link(paint('bold', reference), pr.url)}  ${truncate(pr.title, titleWidth)}`,
  );
  const allNotes = [...notes, stackedOn(pr), updatedAgo(pr)].filter(Boolean);
  console.log(`      ${allNotes.join(paint('dim', ' · '))}`);
};

const byNewestUpdate = (a: PullRequest, b: PullRequest) =>
  b.updatedAt.localeCompare(a.updatedAt);

type StagedPr = { pr: AuthoredPr; stage: Stage; reasons: string[] };

const reasonNotes = ({ stage, reasons }: StagedPr) =>
  reasons.map((reason) =>
    stage === 'needsAction' ? paint('red', reason) : reason,
  );

const printRepoSummary = (stagedPrs: StagedPr[]) => {
  const countsByRepo = new Map<string, Record<Stage, number>>();
  for (const { pr, stage } of stagedPrs) {
    const counts = countsByRepo.get(pr.repository.nameWithOwner) ?? {
      needsAction: 0,
      ready: 0,
      waiting: 0,
      draft: 0,
    };
    counts[stage]++;
    countsByRepo.set(pr.repository.nameWithOwner, counts);
  }

  const total = (counts: Record<Stage, number>) =>
    STAGE_ORDER.reduce((sum, stage) => sum + counts[stage], 0);
  const countCell = (count: number, stage: Stage) =>
    count === 0 ? paint('dim', '·') : paint(STAGES[stage].style, String(count));

  heading(
    'Your open PRs',
    `${stagedPrs.length} in ${countsByRepo.size} repositories`,
  );
  table(
    [
      { header: 'Repository' },
      ...STAGE_ORDER.map((stage) => ({
        header: paint(STAGES[stage].style, STAGES[stage].marker),
        align: 'right' as const,
      })),
      { header: 'All', align: 'right' },
    ],
    [...countsByRepo]
      .toSorted(([, a], [, b]) => total(b) - total(a))
      .map(([repo, counts]) => [
        repo,
        ...STAGE_ORDER.map((stage) => countCell(counts[stage], stage)),
        paint('bold', String(total(counts))),
      ]),
  );
  console.log(
    paint(
      'dim',
      STAGE_ORDER.map(
        (s) => `${STAGES[s].marker} ${STAGES[s].heading.toLowerCase()}`,
      ).join('  '),
    ),
  );
};

const printByStage = (stagedPrs: StagedPr[]) => {
  for (const stage of STAGE_ORDER) {
    const inStage = stagedPrs.filter((staged) => staged.stage === stage);
    heading(STAGES[stage].heading, String(inStage.length));
    for (const staged of inStage) {
      printPr(staged.pr, STAGES[stage], reasonNotes(staged));
    }
  }
};

const printByRepo = (stagedPrs: StagedPr[]) => {
  const prsByRepo = new Map<string, StagedPr[]>();
  for (const staged of stagedPrs) {
    const repo = staged.pr.repository.nameWithOwner;
    prsByRepo.set(repo, [...(prsByRepo.get(repo) ?? []), staged]);
  }
  const busiestFirst = [...prsByRepo].toSorted(
    ([, a], [, b]) => b.length - a.length,
  );
  for (const [repo, inRepo] of busiestFirst) {
    heading(repo, String(inRepo.length));
    const ordered = inRepo.toSorted(
      (a, b) =>
        STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage) ||
        byNewestUpdate(a.pr, b.pr),
    );
    for (const staged of ordered) {
      printPr(staged.pr, STAGES[staged.stage], reasonNotes(staged), false);
    }
  }
};

const printReviewRequests = (
  title: string,
  prs: ReviewRequestedPr[],
  viewerLogin: string,
  withTeams: boolean,
) => {
  heading(title, String(prs.length));
  for (const pr of prs) {
    printPr(pr, REVIEW_MARKER, [
      `by ${pr.author?.login ?? 'ghost'}`,
      ...(withTeams
        ? teamLabels(pr, viewerLogin).map((team) => paint('cyan', team))
        : []),
    ]);
  }
};

const { values: options } = parseArgs({
  options: {
    'by-repo': { type: 'boolean' },
    interactive: { type: 'boolean', short: 'i' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

try {
  const [viewerLogin, listedPrs, reviewRequestedPrs] = await step(
    'Searching your PRs and review requests',
    () =>
      Promise.all([
        runGh(['api', 'user', '--jq', '.login']),
        searchPullRequests<PullRequest>(AUTHORED_SEARCH, PR_LIST_FIELDS),
        searchPullRequests<ReviewRequestedPr>(
          REVIEW_SEARCH,
          REVIEW_REQUEST_FIELDS,
        ),
      ]),
    ([, listed, reviews]) =>
      `Found ${listed.length} open PRs, and ${reviews.length} review requests`,
  );

  const statuses = await step(
    'Reading checks',
    (update) =>
      fetchStatuses(listedPrs, (fetched) =>
        update(`Reading checks · ${fetched} of ${listedPrs.length} PRs`),
      ),
    () => `Read the checks on ${listedPrs.length} PRs`,
  );

  const stagedPrs = listedPrs
    .flatMap((pr) => {
      const status = statuses.get(pr.id);
      return status ? [{ ...pr, ...status }] : [];
    })
    .toSorted(byNewestUpdate)
    .map((pr) => ({ pr, ...stageOf(pr) }));

  const humanReviewPrs = reviewRequestedPrs
    .filter((pr) => pr.author?.__typename !== 'Bot')
    .toSorted(byNewestUpdate);
  const botReviewCount = reviewRequestedPrs.length - humanReviewPrs.length;
  if (botReviewCount > 0) {
    done(`Left out ${botReviewCount} review requests from bots`);
  }
  const personalReviewPrs = humanReviewPrs.filter((pr) =>
    isRequestedFromViewer(pr, viewerLogin),
  );
  const teamReviewPrs = humanReviewPrs.filter(
    (pr) => !isRequestedFromViewer(pr, viewerLogin),
  );

  if (options.interactive) {
    const { pickAndOpen } = await import('./lib/pick.mts');
    await pickAndOpen('Open a PR', [
      ...stagedPrs.map(({ pr, stage, reasons }) => ({
        label: `${paint(STAGES[stage].style, STAGES[stage].marker)} ${repoLabel(pr)}#${pr.number}  ${pr.title}`,
        description: [STAGES[stage].heading, ...reasons].join(' · '),
        url: pr.url,
      })),
      ...humanReviewPrs.map((pr) => ({
        label: `${paint(REVIEW_MARKER.style, REVIEW_MARKER.marker)} ${repoLabel(pr)}#${pr.number}  ${pr.title}`,
        description: `Review requested · by ${pr.author?.login ?? 'ghost'}`,
        url: pr.url,
      })),
    ]);
  } else {
    printRepoSummary(stagedPrs);
    if (options['by-repo']) {
      printByRepo(stagedPrs);
    } else {
      printByStage(stagedPrs);
    }
    printReviewRequests(
      'Needs your review',
      personalReviewPrs,
      viewerLogin,
      false,
    );
    printReviewRequests(
      "Needs your teams' review",
      teamReviewPrs,
      viewerLogin,
      true,
    );
  }
} catch (error) {
  failed((error as Error).message);
  process.exit(1);
}
