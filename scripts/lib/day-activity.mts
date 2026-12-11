// Collects what you did on GitHub per day in Norwegian time: commits, PRs, reviews, comments, branches and pushes.

import { readFreshCache, writeCache } from './cache.mts';
import { fetchViewerLogin, ghJson, ghJsonLines } from './github-api.mts';
import { mapWithConcurrency, type Style } from './run-log.mts';

const TIME_ZONE = 'Europe/Oslo';
const SEARCH_LIMIT = '1000';
const REVIEW_FETCH_CONCURRENCY = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

// A day still in progress, or only just over, is fetched again once its cached copy is this old.
const UNFINISHED_DAY_MAX_AGE_MS = 10 * 60 * 1000;
// The Events API can trail by a while, so a day counts as final only this long after midnight.
const DAY_SETTLES_AFTER_MS = 60 * 60 * 1000;

export const KINDS = {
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

export type Kind = keyof typeof KINDS;

export const KIND_WIDTH = Math.max(
  ...Object.values(KINDS).map((kind) => kind.label.length),
);

export type Activity = {
  time: string;
  kind: Kind;
  detail?: string;
  repo: string;
  title: string;
  url: string;
};

export type DayActivity = {
  date: string;
  fetchedAt: string;
  activities: Activity[];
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

export type GitHubEvent = {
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

type DaysWindow = {
  firstDate: string;
  lastDate: string;
  startMs: number;
  endMs: number;
  searchRange: string;
};

export const osloDate = (ms: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(ms);

export const todayInOslo = () => osloDate(Date.now());

/** Returns the `count` days up to and including today, oldest first. */
export const lastDays = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    osloDate(Date.now() - (count - 1 - index) * DAY_MS),
  );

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

/** Turns `YYYY-MM-DD`, `today`, `yesterday` or `-<days>` into a date, or returns undefined where it is none of those. */
export const parseDay = (day: string | undefined) => {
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
  return undefined;
};

/** Spans Oslo midnight at the start of `firstDate` to midnight at the end of `lastDate`. */
const daysWindow = (firstDate: string, lastDate: string): DaysWindow => {
  const start = `${firstDate}T00:00:00${osloOffset(firstDate)}`;
  const end = `${lastDate}T23:59:59${osloOffset(lastDate)}`;
  return {
    firstDate,
    lastDate,
    startMs: Date.parse(start),
    endMs: Date.parse(end) + 1000,
    searchRange: `${start}..${end}`,
  };
};

const isInDay = (time: string, day: DaysWindow) => {
  const ms = Date.parse(time);
  return ms >= day.startMs && ms < day.endMs;
};

const fetchCommits = async (login: string, day: DaysWindow) => {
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
  day: DaysWindow,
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

/** Lists the reviews you submitted in the window, with their state, from every PR you reviewed that has changed since. */
const fetchReviews = async (login: string, day: DaysWindow) => {
  const reviewedPrs = await ghJson<SearchedItem[]>([
    'search',
    'prs',
    `--reviewed-by=${login}`,
    `--updated=>=${day.firstDate}`,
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

/** Turns one Events API entry into an activity, or undefined for the event types not shown. */
export const activityFromEvent = (event: GitHubEvent): Activity | undefined => {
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

const fetchEvents = async (login: string, day: DaysWindow) => {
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
export const deduplicate = (activities: Activity[]) => {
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

export const clockTime = (time: string) =>
  new Intl.DateTimeFormat('nb-NO', {
    timeZone: TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
  }).format(Date.parse(time));

/** Folds the pushes, or branch changes, one repository saw in the same minute into one line, as a rebase of a stack makes many. */
export const foldBursts = (activities: Activity[]) => {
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

/** Fetches every activity in the window with one call per source, so several days cost what one does. */
const downloadActivities = async (
  window: DaysWindow,
  onProgress: (status: string) => void,
) => {
  const login = await fetchViewerLogin();
  const sources = {
    commits: fetchCommits(login, window),
    PRs: fetchCreated('prs', login, window),
    issues: fetchCreated('issues', login, window),
    reviews: fetchReviews(login, window),
    events: fetchEvents(login, window),
  };
  const label =
    window.firstDate === window.lastDate
      ? window.firstDate
      : `${window.firstDate} to ${window.lastDate}`;
  const pending = new Set(Object.keys(sources));
  const showPending = () =>
    onProgress(
      `Collecting activity for ${label} · waiting for ${[...pending].join(', ')}`,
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
  return results.flat();
};

const activityCacheKey = (date: string) => `activity-${date}`;

/** Accepts a cached day for good once it was fetched after the day settled, and otherwise only while recent. */
export const isDayCacheFresh = (date: string) => {
  const dayEndMs = daysWindow(date, date).endMs;
  return (cachedAt: Date) =>
    cachedAt.getTime() >= dayEndMs + DAY_SETTLES_AFTER_MS ||
    Date.now() - cachedAt.getTime() < UNFINISHED_DAY_MAX_AGE_MS;
};

/** Loads the activity of each date, fetching the days the cache lacks together in one window. */
export const loadDaysActivity = async (
  dates: string[],
  onProgress: (status: string) => void,
  { refresh = false } = {},
): Promise<DayActivity[]> => {
  const cachedDays = refresh
    ? []
    : await Promise.all(
        dates.map((date) =>
          readFreshCache<Activity[]>(
            activityCacheKey(date),
            isDayCacheFresh(date),
          ),
        ),
      );
  const loaded = new Map(
    dates.flatMap((date, index) => {
      const cached = cachedDays[index];
      return cached
        ? [
            [
              date,
              { date, fetchedAt: cached.fetchedAt, activities: cached.data },
            ],
          ]
        : [];
    }),
  );

  const missingDates = dates.filter((date) => !loaded.has(date)).toSorted();
  if (missingDates.length > 0) {
    const fetchedAt = new Date().toISOString();
    const fetched = await downloadActivities(
      daysWindow(missingDates[0], missingDates[missingDates.length - 1]),
      onProgress,
    );
    for (const date of missingDates) {
      const activities = foldBursts(
        deduplicate(
          fetched.filter(
            (activity) => osloDate(Date.parse(activity.time)) === date,
          ),
        ),
      );
      await writeCache(activityCacheKey(date), { fetchedAt, data: activities });
      loaded.set(date, { date, fetchedAt, activities });
    }
  }

  return dates.flatMap((date) => loaded.get(date) ?? []);
};

export const loadDayActivity = async (
  date: string,
  onProgress: (status: string) => void,
  { refresh = false } = {},
): Promise<DayActivity> => {
  const [day] = await loadDaysActivity([date], onProgress, { refresh });
  return day;
};

// Pushes and branch changes repeat the commits they carry, and one stack rebase makes dozens.
const ECHO_KINDS: ReadonlySet<Kind> = new Set(['push', 'branch']);

/** Counts each day's activities for a sparkline, leaving out pushes and branch changes. */
export const workPerDay = (days: Activity[][]) =>
  days.map(
    (activities) =>
      activities.filter((activity) => !ECHO_KINDS.has(activity.kind)).length,
  );

/** Counts the activities of each kind, the most frequent first, leaving out kinds with none. */
export const countsByKind = (activities: Activity[]) =>
  (Object.keys(KINDS) as Kind[])
    .map((kind) => ({
      kind,
      count: activities.filter((activity) => activity.kind === kind).length,
    }))
    .filter(({ count }) => count > 0)
    .toSorted((a, b) => b.count - a.count);
