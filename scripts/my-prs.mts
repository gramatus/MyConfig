#!/usr/bin/env node
// Opens the GitHub browser at your open PRs, or prints them by what each waits for, with the PRs waiting for your review.
// Usage: my-prs [-p | --print] [--by-repo] [-r | --refresh]

import { parseArgs } from 'node:util';

import { fetchedAgo } from './lib/cache.mts';
import { repoLabel } from './lib/github-api.mts';
import { browseGitHub } from './lib/github-browser.mts';
import {
  daysSinceUpdate,
  loadOpenPrs,
  type PullRequest,
  REVIEW_MARKER,
  type ReviewPr,
  type Stage,
  STAGE_ORDER,
  type StagedPr,
  STAGES,
  STALE_AFTER_DAYS,
} from './lib/open-prs.mts';
import {
  done,
  failed,
  heading,
  link,
  paint,
  step,
  type Style,
  table,
  terminalWidth,
  truncate,
} from './lib/run-log.mts';

const USAGE = `Usage: my-prs [-p | --print] [--by-repo] [-r | --refresh]

  -p, --print    print the lists rather than open the browser; the default when piped
  --by-repo      with --print, list your PRs under each repository, the busiest first
  -r, --refresh  fetch from GitHub even where the cache is under half an hour old`;

const ABANDONED_AFTER_DAYS = 90;

const updatedAgo = (pr: PullRequest) => {
  const days = daysSinceUpdate(pr);
  const text = days === 0 ? 'updated today' : `updated ${days}d ago`;
  if (days >= ABANDONED_AFTER_DAYS) {
    return paint('red', text);
  }
  return days >= STALE_AFTER_DAYS ? paint('yellow', text) : paint('dim', text);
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
    ? `${repoLabel(pr.repository.nameWithOwner)}#${pr.number}`
    : `#${pr.number}`;
  const titleWidth = terminalWidth() - reference.length - 6;
  console.log(
    `  ${paint(marker.style, marker.marker)} ${link(paint('bold', reference), pr.url)}  ${truncate(pr.title, titleWidth)}`,
  );
  const allNotes = [...notes, stackedOn(pr), updatedAgo(pr)].filter(Boolean);
  console.log(`      ${allNotes.join(paint('dim', ' · '))}`);
};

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
      (a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage),
    );
    for (const staged of ordered) {
      printPr(staged.pr, STAGES[staged.stage], reasonNotes(staged), false);
    }
  }
};

const printReviewRequests = (
  title: string,
  reviews: ReviewPr[],
  withTeams: boolean,
) => {
  heading(title, String(reviews.length));
  for (const { pr, teams } of reviews) {
    printPr(pr, REVIEW_MARKER, [
      `by ${pr.author?.login ?? 'ghost'}`,
      ...(withTeams ? teams.map((team) => paint('cyan', team)) : []),
    ]);
  }
};

const printOpenPrs = async (byRepo: boolean, refresh: boolean) => {
  const openPrs = await step(
    'Loading your PRs and review requests',
    (update) => loadOpenPrs(update, { refresh }),
    (loaded) =>
      `Loaded ${loaded.authored.length} open PRs and ${loaded.reviewRequests.length} review requests, fetched ${fetchedAgo(loaded.fetchedAt)}`,
  );
  if (openPrs.botReviewCount > 0) {
    done(`Left out ${openPrs.botReviewCount} review requests from bots`);
  }

  printRepoSummary(openPrs.authored);
  if (byRepo) {
    printByRepo(openPrs.authored);
  } else {
    printByStage(openPrs.authored);
  }
  printReviewRequests(
    'Needs your review',
    openPrs.reviewRequests.filter((review) => review.isRequestedFromViewer),
    false,
  );
  printReviewRequests(
    "Needs your teams' review",
    openPrs.reviewRequests.filter((review) => !review.isRequestedFromViewer),
    true,
  );
};

const { values: options } = parseArgs({
  options: {
    print: { type: 'boolean', short: 'p' },
    'by-repo': { type: 'boolean' },
    refresh: { type: 'boolean', short: 'r' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

try {
  const refresh = Boolean(options.refresh);
  if (options.print || !process.stdout.isTTY) {
    await printOpenPrs(Boolean(options['by-repo']), refresh);
  } else {
    await browseGitHub({ view: 'prs' }, { refresh });
  }
} catch (error) {
  failed((error as Error).message);
  process.exit(1);
}
