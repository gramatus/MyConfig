#!/usr/bin/env node
// Shows your GitHub activity for one day in Norwegian time: commits, PRs, reviews, comments, branches and pushes.
// Usage: gh-activity [YYYY-MM-DD | today | yesterday | -<days>] [--by-repo] [-i | --interactive]

import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';

import {
  failed,
  heading,
  link,
  mapWithConcurrency,
  paint,
  step,
  type Style,
  terminalWidth,
  truncate,
} from './lib/run-log.mts';

const USAGE = `Usage: gh-activity [day] [--by-repo] [-i | --interactive]

  day               YYYY-MM-DD, today, yesterday or -<days>, such as -2; today when left out
  --by-repo         list the day under each repository rather than as one timeline
  -i, --interactive pick an event by typing part of it, and open it in the browser`;

const TIME_ZONE = 'Europe/Oslo';
const HOME_OWNER = 'helse-sorost';
const SEARCH_LIMIT = '1000';
const REVIEW_FETCH_CONCURRENCY = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

const KINDS = {
  commit: { label: 'commit', plural: 'commits', marker: '●', style: 'green' },
  prCreated: {
    label: 'opened PR',
    plural: 'PRs opened',
    marker: '◆',
    style: 'cyan',
  },
  review: { label: 'review', plural: 'reviews', marker: '◉', style: 'magenta' },
  reviewComment: {
    label: 'review note',
    plural: 'review notes',
    marker: '◌',
    style: 'magenta',
  },
  prComment: {
    label: 'PR comment',
    plural: 'PR comments',
    marker: '◌',
    style: 'blue',
  },
  issueCreated: {
    label: 'opened issue',
    plural: 'issues opened',
    marker: '◆',
    style: 'yellow',
  },
  issueComment: {
    label: 'issue comment',
    plural: 'issue comments',
    marker: '◌',
    style: 'yellow',
  },
  branch: {
    label: 'branch',
    plural: 'branch changes',
    marker: '⑂',
    style: 'gray',
  },
  push: { label: 'push', plural: 'pushes', marker: '↑', style: 'gray' },
  release: {
    label: 'release',
    plural: 'releases',
    marker: '★',
    style: 'green',
  },
} as const satisfies Record<
  string,
  { label: string; plural: string; marker: string; style: Style }
>;

type Kind = keyof typeof KINDS;

type Activity = {
  time: string;
  kind: Kind;
  detail?: string;
  repo: string;
  title: string;
  url: string;
};

type SearchedCommit = {
  sha: string;
  repository: { fullName: string };
  commit: { message: string; committer: { date: string } };
};

type SearchedItem = {
  number: number;
  title: string;
  url: string;
  createdAt: string;
  repository: { nameWithOwner: string };
};

type Review = {
  user: { login: string } | null;
  state: string;
  submitted_at: string;
};

type GitHubEvent = {
  type: string;
  created_at: string;
  repo: { name: string };
  payload: {
    ref?: string | null;
    ref_type?: string;
    size?: number;
    action?: string;
    pull_request?: { number?: number };
    review?: { state?: string };
    issue?: { title?: string; html_url?: string; pull_request?: unknown };
    comment?: { body?: string; html_url?: string };
    release?: { tag_name?: string; html_url?: string };
  };
};

type DayWindow = {
  date: string;
  startMs: number;
  endMs: number;
  searchRange: string;
};

const runGh = async (args: string[]) => {
  try {
    const { stdout } = await promisify(execFile)('gh', args, {
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(
      `gh ${args.slice(0, 2).join(' ')} failed${stderr ? `: ${stderr}` : ''}`,
    );
  }
};

const ghJson = async <T,>(args: string[]) => JSON.parse(await runGh(args)) as T;

const ghJsonLines = async <T,>(args: string[]) =>
  (await runGh(args))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);

const osloDate = (ms: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(ms);

/** Returns Oslo's UTC offset on `date`, such as `+01:00`, read at noon so a DST switch at night does not shift it. */
const osloOffset = (date: string) => {
  const zoneName = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    timeZoneName: 'longOffset',
  })
    .formatToParts(Date.parse(`${date}T12:00:00Z`))
    .find((part) => part.type === 'timeZoneName')?.value;
  return !zoneName || zoneName === 'GMT' ? '+00:00' : zoneName.slice(3);
};

const parseDay = (day: string | undefined) => {
  if (!day || day === 'today') {
    return osloDate(Date.now());
  }
  if (day === 'yesterday') {
    return osloDate(Date.now() - DAY_MS);
  }
  if (/^-\d+$/.test(day)) {
    return osloDate(Date.now() + Number(day) * DAY_MS);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day))) {
    return day;
  }
  throw new Error(`"${day}" is not a day. ${USAGE.split('\n')[0]}`);
};

const dayWindow = (date: string): DayWindow => {
  const offset = osloOffset(date);
  const start = `${date}T00:00:00${offset}`;
  const end = `${date}T23:59:59${offset}`;
  return {
    date,
    startMs: Date.parse(start),
    endMs: Date.parse(end) + 1000,
    searchRange: `${start}..${end}`,
  };
};

const isInDay = (time: string, day: DayWindow) => {
  const ms = Date.parse(time);
  return ms >= day.startMs && ms < day.endMs;
};

const fetchCommits = async (login: string, day: DayWindow) => {
  const commits = await ghJson<SearchedCommit[]>([
    'search',
    'commits',
    `--author=${login}`,
    `--committer-date=${day.searchRange}`,
    '--limit',
    SEARCH_LIMIT,
    '--json',
    'repository,sha,commit',
  ]);
  return commits.map((found): Activity => ({
    time: found.commit.committer.date,
    kind: 'commit',
    repo: found.repository.fullName,
    title: found.commit.message.split('\n')[0],
    url: `https://github.com/${found.repository.fullName}/commit/${found.sha}`,
  }));
};

const fetchCreated = async (
  what: 'prs' | 'issues',
  login: string,
  day: DayWindow,
) => {
  const items = await ghJson<SearchedItem[]>([
    'search',
    what,
    `--author=${login}`,
    `--created=${day.searchRange}`,
    '--limit',
    SEARCH_LIMIT,
    '--json',
    'repository,title,url,createdAt,number',
  ]);
  return items.map((item): Activity => ({
    time: item.createdAt,
    kind: what === 'prs' ? 'prCreated' : 'issueCreated',
    repo: item.repository.nameWithOwner,
    title: `#${item.number} ${item.title}`,
    url: item.url,
  }));
};

const reviewState = (state: string | undefined) =>
  state?.toLowerCase().replaceAll('_', ' ');

/** Lists the reviews you submitted on the day, with their state, from every PR you reviewed that has changed since. */
const fetchReviews = async (login: string, day: DayWindow) => {
  const reviewedPrs = await ghJson<SearchedItem[]>([
    'search',
    'prs',
    `--reviewed-by=${login}`,
    `--updated=>=${day.date}`,
    '--limit',
    SEARCH_LIMIT,
    '--json',
    'repository,title,url,number,createdAt',
  ]);
  const reviewsPerPr = await mapWithConcurrency(
    reviewedPrs,
    REVIEW_FETCH_CONCURRENCY,
    async (pr) => {
      const reviews = await ghJsonLines<Review>([
        'api',
        '--paginate',
        `repos/${pr.repository.nameWithOwner}/pulls/${pr.number}/reviews`,
        '--jq',
        '.[]',
      ]);
      return reviews
        .filter(
          (review) =>
            review.user?.login === login && isInDay(review.submitted_at, day),
        )
        .map((review): Activity => ({
          time: review.submitted_at,
          kind: 'review',
          detail: reviewState(review.state),
          repo: pr.repository.nameWithOwner,
          title: `#${pr.number} ${pr.title}`,
          url: pr.url,
        }));
    },
  );
  return reviewsPerPr.flat();
};

const oneLine = (text: string | undefined) =>
  (text ?? '').replaceAll(/\s+/g, ' ').trim();

const branchName = (ref: string | null | undefined) =>
  (ref ?? 'unknown').replace(/^refs\/heads\//, '');

/** Turns one Events API entry into an activity, or undefined for the event types this script does not show. */
const activityFromEvent = (event: GitHubEvent): Activity | undefined => {
  const repo = event.repo.name;
  const repoUrl = `https://github.com/${repo}`;
  const base = { time: event.created_at, repo };
  const { payload } = event;
  const prNumber = payload.pull_request?.number;
  switch (event.type) {
    case 'PullRequestReviewEvent':
      return {
        ...base,
        kind: 'review',
        detail: reviewState(payload.review?.state),
        title: `#${prNumber}`,
        url: `${repoUrl}/pull/${prNumber}`,
      };
    case 'PullRequestReviewCommentEvent':
      return {
        ...base,
        kind: 'reviewComment',
        title: oneLine(payload.comment?.body),
        url: payload.comment?.html_url ?? repoUrl,
      };
    case 'IssueCommentEvent':
      return {
        ...base,
        kind: payload.issue?.pull_request ? 'prComment' : 'issueComment',
        title: payload.issue?.title ?? '(deleted issue)',
        url: payload.comment?.html_url ?? payload.issue?.html_url ?? repoUrl,
      };
    case 'CreateEvent':
    case 'DeleteEvent':
      return payload.ref_type === 'repository'
        ? undefined
        : {
            ...base,
            kind: 'branch',
            detail:
              `${event.type === 'CreateEvent' ? 'created' : 'deleted'} ${payload.ref_type ?? ''}`.trim(),
            title: branchName(payload.ref),
            url: repoUrl,
          };
    case 'PushEvent':
      return {
        ...base,
        kind: 'push',
        detail:
          payload.size === undefined ? undefined : `${payload.size} commits`,
        title: branchName(payload.ref),
        url: `${repoUrl}/tree/${branchName(payload.ref)}`,
      };
    case 'ReleaseEvent':
      return {
        ...base,
        kind: 'release',
        title: payload.release?.tag_name ?? 'unknown',
        url: payload.release?.html_url ?? repoUrl,
      };
    default:
      return undefined;
  }
};

const fetchEvents = async (login: string, day: DayWindow) => {
  const events = await ghJsonLines<GitHubEvent>([
    'api',
    '--paginate',
    `users/${login}/events`,
    '--jq',
    '.[]',
  ]);
  return events
    .filter((event) => isInDay(event.created_at, day))
    .map(activityFromEvent)
    .filter((activity): activity is Activity => activity !== undefined);
};

const byTime = (a: Activity, b: Activity) =>
  Date.parse(a.time) - Date.parse(b.time);

const richness = (activity: Activity) =>
  (activity.detail ? 1000 : 0) + activity.title.length;

/** Keeps one activity per kind and address, preferring the one that says more, such as a review with its PR title. */
const deduplicate = (activities: Activity[]) => {
  const byKey = new Map<string, Activity>();
  for (const activity of activities.toSorted(byTime)) {
    const isRepeatable = activity.kind === 'push' || activity.kind === 'branch';
    const key = `${activity.kind} ${activity.url} ${isRepeatable ? activity.time : ''}`;
    const seen = byKey.get(key);
    if (!seen || richness(activity) > richness(seen)) {
      byKey.set(key, { ...activity, time: seen?.time ?? activity.time });
    }
  }
  return [...byKey.values()].toSorted(byTime);
};

/** Folds the pushes, or branch changes, one repository saw in the same minute into one line, as a rebase of a stack makes many. */
const foldBursts = (activities: Activity[]) => {
  const folded: Activity[] = [];
  const burstByKey = new Map<string, { activity: Activity; names: string[] }>();
  for (const activity of activities) {
    if (activity.kind !== 'push' && activity.kind !== 'branch') {
      folded.push(activity);
      continue;
    }
    const key = `${activity.kind} ${activity.detail} ${activity.repo} ${clockTime(activity.time)}`;
    const burst = burstByKey.get(key);
    if (!burst) {
      const started = { activity: { ...activity }, names: [activity.title] };
      burstByKey.set(key, started);
      folded.push(started.activity);
      continue;
    }
    burst.names.push(activity.title);
    burst.activity.title = burst.names.join(', ');
    const branches = `${burst.names.length} branches`;
    burst.activity.detail =
      activity.kind === 'push'
        ? branches
        : activity.detail?.replace(/branch$/, branches);
  }
  return folded;
};

const clockTime = (time: string) =>
  new Intl.DateTimeFormat('nb-NO', {
    timeZone: TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
  }).format(Date.parse(time));

const repoLabel = (repo: string) => {
  const [owner, name] = repo.split('/');
  return owner === HOME_OWNER ? name : repo;
};

const KIND_WIDTH = Math.max(
  ...Object.values(KINDS).map((kind) => kind.label.length),
);

const printActivity = (activity: Activity, repoWidth: number) => {
  const kind = KINDS[activity.kind];
  const repo =
    repoWidth > 0 ? `${repoLabel(activity.repo).padEnd(repoWidth)}  ` : '';
  const detail = activity.detail
    ? ` ${paint('dim', `(${activity.detail})`)}`
    : '';
  const fixedWidth = 5 + 2 + 2 + KIND_WIDTH + 2 + repo.length;
  const titleWidth =
    terminalWidth() -
    fixedWidth -
    (activity.detail ? activity.detail.length + 3 : 0);
  console.log(
    `${paint('dim', clockTime(activity.time))}  ${paint(kind.style, `${kind.marker} ${kind.label.padEnd(KIND_WIDTH)}`)}  ${paint('bold', repo)}${link(truncate(activity.title, titleWidth), activity.url)}${detail}`,
  );
};

const printTimeline = (activities: Activity[]) => {
  const repoWidth = Math.max(
    ...activities.map((a) => repoLabel(a.repo).length),
  );
  for (const activity of activities) {
    printActivity(activity, repoWidth);
  }
};

const printByRepo = (activities: Activity[]) => {
  const byRepo = new Map<string, Activity[]>();
  for (const activity of activities) {
    byRepo.set(activity.repo, [...(byRepo.get(activity.repo) ?? []), activity]);
  }
  for (const [repo, inRepo] of [...byRepo].toSorted(
    ([, a], [, b]) => b.length - a.length,
  )) {
    heading(repoLabel(repo), String(inRepo.length));
    for (const activity of inRepo) {
      printActivity(activity, 0);
    }
  }
};

const printSummary = (activities: Activity[]) => {
  const counts = Object.keys(KINDS)
    .map((kind) => ({
      kind: kind as Kind,
      count: activities.filter((activity) => activity.kind === kind).length,
    }))
    .filter(({ count }) => count > 0)
    .toSorted((a, b) => b.count - a.count);
  const repoCount = new Set(activities.map((activity) => activity.repo)).size;
  console.log(
    `\n${counts
      .map(({ kind, count }) =>
        paint(
          KINDS[kind].style,
          `${count} ${count === 1 ? KINDS[kind].label : KINDS[kind].plural}`,
        ),
      )
      .join(paint('dim', ' · '))}`,
  );
  console.log(
    paint('dim', `${activities.length} events in ${repoCount} repositories`),
  );
};

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: false,
  args: process.argv
    .slice(2)
    .map((arg) => (/^-\d+$/.test(arg) ? `--days-back=${arg}` : arg)),
  options: {
    'by-repo': { type: 'boolean' },
    'days-back': { type: 'string' },
    interactive: { type: 'boolean', short: 'i' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

try {
  const day = dayWindow(parseDay(options['days-back'] ?? positionals[0]));
  const activities = await step(
    `Collecting activity for ${day.date}`,
    async (update) => {
      const login = await runGh(['api', 'user', '--jq', '.login']);
      const sources = {
        commits: fetchCommits(login, day),
        PRs: fetchCreated('prs', login, day),
        issues: fetchCreated('issues', login, day),
        reviews: fetchReviews(login, day),
        events: fetchEvents(login, day),
      };
      const pending = new Set(Object.keys(sources));
      const showPending = () =>
        update(
          `Collecting activity for ${day.date} · waiting for ${[...pending].join(', ')}`,
        );
      showPending();
      const results = await Promise.all(
        Object.entries(sources).map(async ([name, source]) => {
          const found = await source;
          pending.delete(name);
          showPending();
          return found;
        }),
      );
      return foldBursts(deduplicate(results.flat()));
    },
    (found) => `Collected ${found.length} events for ${day.date}`,
  );

  if (activities.length === 0) {
    console.log(`No activity found for ${day.date}.`);
  } else if (options.interactive) {
    const { pickAndOpen } = await import('./lib/pick.mts');
    await pickAndOpen(
      `Open an event from ${day.date}`,
      activities.map((activity) => ({
        label: `${clockTime(activity.time)}  ${paint(KINDS[activity.kind].style, KINDS[activity.kind].marker)} ${repoLabel(activity.repo)}  ${activity.title}`,
        description: [KINDS[activity.kind].label, activity.detail]
          .filter(Boolean)
          .join(' · '),
        url: activity.url,
      })),
    );
  } else {
    heading(`Your GitHub activity on ${day.date}`, 'in Norwegian time');
    if (options['by-repo']) {
      printByRepo(activities);
    } else {
      printTimeline(activities);
    }
    printSummary(activities);
  }
} catch (error) {
  failed((error as Error).message);
  process.exit(1);
}
