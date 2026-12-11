import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  type Activity,
  activityFromEvent,
  deduplicate,
  foldBursts,
  type GitHubEvent,
  isDayCacheFresh,
  parseDay,
  workPerDay,
} from './lib/day-activity.mts';

const REPO = 'helse-sorost/portal';
const REPO_URL = `https://github.com/${REPO}`;

const event = (
  type: string,
  payload: GitHubEvent['payload'],
  createdAt = '2026-12-09T10:00:00Z',
): GitHubEvent => ({
  type,
  created_at: createdAt,
  repo: { name: REPO },
  payload,
});

const activity = (overrides: Partial<Activity>): Activity => ({
  time: '2026-12-09T10:00:00Z',
  kind: 'push',
  repo: REPO,
  title: 'main',
  url: `${REPO_URL}/tree/main`,
  ...overrides,
});

describe('parseDay - takes the day argument - returns the Oslo date it names, or undefined', () => {
  test('names the Oslo date for today, so a late evening in UTC is already tomorrow in Norway', (t) => {
    t.mock.timers.enable({
      apis: ['Date'],
      now: Date.parse('2026-12-10T23:30:00Z'),
    });

    assert.equal(parseDay(undefined), '2026-12-11');
    assert.equal(parseDay('today'), '2026-12-11');
    assert.equal(parseDay('yesterday'), '2026-12-10');
    assert.equal(parseDay('-2'), '2026-12-09');
  });

  test('keeps a written date and refuses anything else', () => {
    assert.equal(parseDay('2026-12-09'), '2026-12-09');
    assert.equal(parseDay('tomorrow'), undefined);
    assert.equal(parseDay('2026-13-45'), undefined);
  });
});

describe('isDayCacheFresh - takes a date - returns whether a copy of that day cached at a given time can stand in for a fetch', () => {
  test('keeps a day for good once it was fetched an hour after its Oslo midnight, because the Events API has caught up by then', (t) => {
    t.mock.timers.enable({
      apis: ['Date'],
      now: Date.parse('2026-12-20T10:00:00Z'),
    });

    assert.equal(
      isDayCacheFresh('2026-12-09')(new Date('2026-12-10T00:00:00Z')),
      true,
    );
  });

  test('fetches a day again once its copy is ten minutes old if it was fetched before the day settled', (t) => {
    t.mock.timers.enable({
      apis: ['Date'],
      now: Date.parse('2026-12-09T23:35:00Z'),
    });
    const isFresh = isDayCacheFresh('2026-12-09');
    const cachedAt = new Date('2026-12-09T23:30:00Z');

    assert.equal(isFresh(cachedAt), true);
    t.mock.timers.setTime(Date.parse('2026-12-09T23:41:00Z'));
    assert.equal(isFresh(cachedAt), false);
  });

  test('measures a summer day to Oslo midnight in summer time, so a copy from 00:30 local is not yet final', (t) => {
    t.mock.timers.enable({
      apis: ['Date'],
      now: Date.parse('2026-07-10T10:00:00Z'),
    });

    assert.equal(
      isDayCacheFresh('2026-07-01')(new Date('2026-07-01T22:30:00Z')),
      false,
    );
    assert.equal(
      isDayCacheFresh('2026-07-01')(new Date('2026-07-01T23:00:00Z')),
      true,
    );
  });
});

describe('activityFromEvent - takes one Events API entry - returns the activity it shows, or undefined', () => {
  test('shows a review with its state and a link to the PR, though the event carries no PR title', () => {
    assert.deepEqual(
      activityFromEvent(
        event('PullRequestReviewEvent', {
          pull_request: { number: 12 },
          review: { state: 'CHANGES_REQUESTED' },
        }),
      ),
      {
        time: '2026-12-09T10:00:00Z',
        repo: REPO,
        kind: 'review',
        detail: 'changes requested',
        title: '#12',
        url: `${REPO_URL}/pull/12`,
      },
    );
  });

  test('shows a comment on a PR as a PR comment and one on an issue as an issue comment', () => {
    const onPr = activityFromEvent(
      event('IssueCommentEvent', {
        issue: { title: 'Fix login', pull_request: {} },
      }),
    );
    const onIssue = activityFromEvent(
      event('IssueCommentEvent', { issue: { title: 'Login broken' } }),
    );

    assert.equal(onPr?.kind, 'prComment');
    assert.equal(onIssue?.kind, 'issueComment');
  });

  test('shows a created or deleted branch by its name, and leaves out a created repository', () => {
    assert.deepEqual(
      activityFromEvent(
        event('DeleteEvent', { ref: 'feature/x', ref_type: 'branch' }),
      ),
      {
        time: '2026-12-09T10:00:00Z',
        repo: REPO,
        kind: 'branch',
        detail: 'deleted branch',
        title: 'feature/x',
        url: REPO_URL,
      },
    );
    assert.equal(
      activityFromEvent(event('CreateEvent', { ref_type: 'repository' })),
      undefined,
    );
  });

  test('shows a push by its branch with no commit count, because the Events API no longer sends one', () => {
    const push = activityFromEvent(
      event('PushEvent', { ref: 'refs/heads/feature/x' }),
    );

    assert.equal(push?.title, 'feature/x');
    assert.equal(push?.detail, undefined);
    assert.equal(push?.url, `${REPO_URL}/tree/feature/x`);
  });

  test('leaves out event types the timeline does not show, such as a star', () => {
    assert.equal(activityFromEvent(event('WatchEvent', {})), undefined);
  });
});

describe('deduplicate - takes the activities every source found - returns one per thing done, oldest first', () => {
  test('keeps one review if both the search and the Events API found it, with the PR title from the search and the earlier time', () => {
    const url = `${REPO_URL}/pull/12`;
    const fromSearch = activity({
      kind: 'review',
      time: '2026-12-09T10:00:05Z',
      detail: 'approved',
      title: '#12 Fix login',
      url,
    });
    const fromEvents = activity({
      kind: 'review',
      time: '2026-12-09T10:00:00Z',
      detail: 'approved',
      title: '#12',
      url,
    });

    assert.deepEqual(deduplicate([fromSearch, fromEvents]), [
      { ...fromSearch, time: '2026-12-09T10:00:00Z' },
    ]);
  });

  test('keeps every push to the same branch at different times, because each push is its own thing done', () => {
    const first = activity({ time: '2026-12-09T10:00:00Z' });
    const second = activity({ time: '2026-12-09T11:00:00Z' });

    assert.deepEqual(deduplicate([second, first]), [first, second]);
  });
});

describe('foldBursts - takes a day of activities - returns them with each burst of pushes or branch changes folded into one line', () => {
  test('folds pushes to several branches of one repository in the same minute into one line naming them, as a stack rebase makes', () => {
    const folded = foldBursts([
      activity({ title: 'p1', time: '2026-12-09T10:00:01Z' }),
      activity({ title: 'p2', time: '2026-12-09T10:00:20Z' }),
      activity({ title: 'p3', time: '2026-12-09T10:00:40Z' }),
    ]);

    assert.equal(folded.length, 1);
    assert.equal(folded[0].title, 'p1, p2, p3');
    assert.equal(folded[0].detail, '3 branches');
  });

  test('folds branches deleted together into one line that counts them', () => {
    const deleted = { kind: 'branch', detail: 'deleted branch' } as const;
    const folded = foldBursts([
      activity({ ...deleted, title: 'p1' }),
      activity({ ...deleted, title: 'p2' }),
    ]);

    assert.equal(folded.length, 1);
    assert.equal(folded[0].detail, 'deleted 2 branches');
  });

  test('keeps pushes apart if they are in different minutes or different repositories', () => {
    const folded = foldBursts([
      activity({ title: 'p1', time: '2026-12-09T10:00:00Z' }),
      activity({ title: 'p2', time: '2026-12-09T10:01:00Z' }),
      activity({ title: 'p3', time: '2026-12-09T10:01:00Z', repo: 'o/other' }),
    ]);

    assert.equal(folded.length, 3);
  });

  test('leaves commits apart even in the same minute, because only pushes and branch changes come in bursts', () => {
    const activities = [
      activity({ kind: 'commit', title: 'one' }),
      activity({ kind: 'commit', title: 'two' }),
    ];

    assert.deepEqual(foldBursts(activities), activities);
  });
});

describe('workPerDay - takes each day of activities - returns how much work each day holds for the week sparkline', () => {
  test('leaves out pushes and branch changes, because they repeat the commits and a stack rebase makes dozens', () => {
    assert.deepEqual(
      workPerDay([
        [
          activity({ kind: 'commit' }),
          activity({ kind: 'push' }),
          activity({ kind: 'branch' }),
          activity({ kind: 'review' }),
        ],
        [],
      ]),
      [2, 0],
    );
  });
});
