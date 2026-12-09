#!/usr/bin/env node
// Opens the GitHub browser at one day's activity in Norwegian time, or prints it as a timeline.
// Usage: gh-activity [YYYY-MM-DD | today | yesterday | -<days>] [-p | --print] [--by-repo] [-r | --refresh]

import { parseArgs } from 'node:util';

import { fetchedAgo } from './lib/cache.mts';
import {
  type Activity,
  clockTime,
  countsByKind,
  KIND_WIDTH,
  KINDS,
  loadDayActivity,
  parseDay,
} from './lib/day-activity.mts';
import { repoLabel } from './lib/github-api.mts';
import { browseGitHub } from './lib/github-browser.mts';
import {
  failed,
  heading,
  link,
  paint,
  step,
  terminalWidth,
  truncate,
} from './lib/run-log.mts';

const USAGE = `Usage: gh-activity [day] [-p | --print] [--by-repo] [-r | --refresh]

  day            YYYY-MM-DD, today, yesterday or -<days>, such as -2; today when left out
  -p, --print    print the day rather than open the browser; the default when piped
  --by-repo      with --print, list the day under each repository rather than as one timeline
  -r, --refresh  fetch from GitHub even where the day is cached`;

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
  const repoCount = new Set(activities.map((activity) => activity.repo)).size;
  console.log(
    `\n${countsByKind(activities)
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

const printDay = async (date: string, byRepo: boolean, refresh: boolean) => {
  const { activities, fetchedAt } = await step(
    `Collecting activity for ${date}`,
    (update) => loadDayActivity(date, update, { refresh }),
    (loaded) =>
      `Collected ${loaded.activities.length} events for ${date}, fetched ${fetchedAgo(loaded.fetchedAt)}`,
  );
  if (activities.length === 0) {
    console.log(`No activity found for ${date}.`);
    return;
  }

  heading(
    `Your GitHub activity on ${date}`,
    `in Norwegian time, fetched ${fetchedAgo(fetchedAt)}`,
  );
  if (byRepo) {
    printByRepo(activities);
  } else {
    printTimeline(activities);
  }
  printSummary(activities);
};

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: false,
  args: process.argv
    .slice(2)
    .map((arg) => (/^-\d+$/.test(arg) ? `--days-back=${arg}` : arg)),
  options: {
    print: { type: 'boolean', short: 'p' },
    'by-repo': { type: 'boolean' },
    refresh: { type: 'boolean', short: 'r' },
    'days-back': { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

try {
  const dayArgument = options['days-back'] ?? positionals[0];
  const date = parseDay(dayArgument);
  if (!date) {
    throw new Error(`"${dayArgument}" is not a day. ${USAGE.split('\n')[0]}`);
  }

  const refresh = Boolean(options.refresh);
  if (options.print || !process.stdout.isTTY) {
    await printDay(date, Boolean(options['by-repo']), refresh);
  } else {
    await browseGitHub({ view: 'day', date }, { refresh });
  }
} catch (error) {
  failed((error as Error).message);
  process.exit(1);
}
