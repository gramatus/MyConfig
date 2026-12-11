import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  type AuthoredPr,
  type CheckContext,
  classifyReviewRequest,
  isStale,
  oldestOpenDays,
  type PullRequest,
  type RequestedReviewer,
  type ReviewedPr,
  type ReviewRequestedPr,
  stagePr,
  updatedSinceReview,
} from './lib/open-prs.mts';

const VIEWER = 'me';

const pullRequest = (overrides: Partial<PullRequest> = {}): PullRequest => ({
  id: 'PR_1',
  number: 1,
  title: 'Add the thing',
  url: 'https://github.com/helse-sorost/portal/pull/1',
  isDraft: false,
  updatedAt: '2026-12-01T10:00:00Z',
  baseRefName: 'main',
  author: { __typename: 'User', login: 'colleague' },
  repository: {
    nameWithOwner: 'helse-sorost/portal',
    defaultBranchRef: { name: 'main' },
  },
  ...overrides,
});

const checkRun = (
  name: string,
  conclusion: string | null,
  startedAt = '2026-12-01T10:00:00Z',
): CheckContext => ({
  __typename: 'CheckRun',
  name,
  status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
  conclusion,
  startedAt,
});

const statusContext = (context: string, state: string): CheckContext => ({
  __typename: 'StatusContext',
  context,
  state,
  createdAt: '2026-12-01T10:00:00Z',
});

type StatusOverrides = Partial<AuthoredPr> & { checks?: CheckContext[] };

const authoredPr = ({
  checks = [checkRun('build', 'SUCCESS')],
  ...overrides
}: StatusOverrides = {}): AuthoredPr => ({
  ...pullRequest(),
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: null,
  commits: {
    nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }],
  },
  ...overrides,
});

const reviewRequestedPr = (
  reviewers: RequestedReviewer[],
  overrides: StatusOverrides = {},
): ReviewRequestedPr => ({
  ...authoredPr(overrides),
  reviewRequests: {
    nodes: reviewers.map((requestedReviewer) => ({ requestedReviewer })),
  },
});

const askedOfViewer: RequestedReviewer = { __typename: 'User', login: VIEWER };
const askedOfTeam: RequestedReviewer = { __typename: 'Team', slug: 'admins' };

describe('stagePr - takes your open PR with its merge state and checks - returns the stage it waits in and its problems', () => {
  test('puts a draft among your drafts even with failing checks and conflicts, because a draft is not asking for anything yet', () => {
    const staged = stagePr(
      authoredPr({
        isDraft: true,
        mergeable: 'CONFLICTING',
        checks: [checkRun('build', 'FAILURE')],
      }),
    );

    assert.equal(staged.stage, 'draft');
    assert.deepEqual(staged.problems, []);
  });

  test('is ready to merge if checks are green and the merge state is clean', () => {
    assert.equal(stagePr(authoredPr()).stage, 'ready');
  });

  test('is ready to merge if checks are green and the merge state only has hooks', () => {
    assert.equal(
      stagePr(authoredPr({ mergeStateStatus: 'HAS_HOOKS' })).stage,
      'ready',
    );
  });

  test('needs a look and names every failing check if the newest run of each failed', () => {
    const staged = stagePr(
      authoredPr({
        checks: [
          checkRun('build', 'FAILURE'),
          checkRun('lint', 'TIMED_OUT'),
          checkRun('test', 'SUCCESS'),
        ],
      }),
    );

    assert.equal(staged.stage, 'needsAction');
    assert.deepEqual(staged.problems, ['failingChecks']);
    assert.deepEqual(staged.reasons, ['failing: build, lint']);
  });

  test('is ready to merge if an earlier run of a check failed but its re-run passed', () => {
    const staged = stagePr(
      authoredPr({
        checks: [
          checkRun('build', 'SUCCESS', '2026-12-01T11:00:00Z'),
          checkRun('build', 'FAILURE', '2026-12-01T10:00:00Z'),
        ],
      }),
    );

    assert.equal(staged.stage, 'ready');
  });

  test('needs a look if the newest run failed even though an earlier run passed', () => {
    const staged = stagePr(
      authoredPr({
        checks: [
          checkRun('build', 'SUCCESS', '2026-12-01T10:00:00Z'),
          checkRun('build', 'FAILURE', '2026-12-01T11:00:00Z'),
        ],
      }),
    );

    assert.equal(staged.stage, 'needsAction');
  });

  test('is ready to merge if a check was cancelled, because only failure, time-out, action required and startup failure count as failing', () => {
    assert.equal(
      stagePr(authoredPr({ checks: [checkRun('build', 'CANCELLED')] })).stage,
      'ready',
    );
  });

  test('needs a look if a commit status reports an error', () => {
    const staged = stagePr(
      authoredPr({ checks: [statusContext('ci/legacy', 'ERROR')] }),
    );

    assert.deepEqual(staged.reasons, ['failing: ci/legacy']);
  });

  test('needs a look and lists each problem if checks fail, it conflicts, changes are requested and it is behind its base', () => {
    const staged = stagePr(
      authoredPr({
        checks: [checkRun('build', 'FAILURE')],
        mergeable: 'CONFLICTING',
        reviewDecision: 'CHANGES_REQUESTED',
        mergeStateStatus: 'BEHIND',
      }),
    );

    assert.equal(staged.stage, 'needsAction');
    assert.deepEqual(staged.problems, [
      'failingChecks',
      'conflicts',
      'changesRequested',
      'behind',
    ]);
    assert.deepEqual(staged.reasons, [
      'failing: build',
      'merge conflicts',
      'changes requested',
      'behind its base',
    ]);
  });

  test('needs a look if it conflicts even while checks are still running, because a conflict needs you whatever the checks say', () => {
    const staged = stagePr(
      authoredPr({
        mergeable: 'CONFLICTING',
        checks: [checkRun('build', null)],
      }),
    );

    assert.equal(staged.stage, 'needsAction');
  });

  test('waits for checks if a check is still running, even with a clean merge state', () => {
    const staged = stagePr(authoredPr({ checks: [checkRun('build', null)] }));

    assert.equal(staged.stage, 'waiting');
    assert.deepEqual(staged.reasons, ['checks running']);
  });

  test('waits for checks if a commit status is pending', () => {
    const staged = stagePr(
      authoredPr({ checks: [statusContext('ci/legacy', 'PENDING')] }),
    );

    assert.deepEqual(staged.reasons, ['checks running']);
  });

  test('waits for review if checks are green but merging is blocked on a required review', () => {
    const staged = stagePr(
      authoredPr({
        mergeStateStatus: 'BLOCKED',
        reviewDecision: 'REVIEW_REQUIRED',
      }),
    );

    assert.equal(staged.stage, 'waiting');
    assert.deepEqual(staged.reasons, ['review']);
  });

  test('waits and names the merge state if merging is blocked for a reason other than review', () => {
    const staged = stagePr(authoredPr({ mergeStateStatus: 'BLOCKED' }));

    assert.equal(staged.stage, 'waiting');
    assert.deepEqual(staged.reasons, ['merge state blocked']);
  });

  test('is ready to merge if the head commit has no checks at all', () => {
    assert.equal(stagePr(authoredPr({ checks: [] })).stage, 'ready');
  });
});

describe('classifyReviewRequest - takes a PR waiting for your review and your login - returns whether you can review it now and why not', () => {
  test('can be reviewed now if checks are green and it merges cleanly', () => {
    const review = classifyReviewRequest(
      reviewRequestedPr([askedOfViewer]),
      VIEWER,
    );

    assert.equal(review.isReviewableNow, true);
    assert.deepEqual(review.reasons, []);
  });

  test('is asked of you by name if you are a requested user, and of a team if only your team is', () => {
    const byName = classifyReviewRequest(
      reviewRequestedPr([askedOfViewer]),
      VIEWER,
    );
    const byTeam = classifyReviewRequest(
      reviewRequestedPr([askedOfTeam, { __typename: 'User', login: 'other' }]),
      VIEWER,
    );

    assert.equal(byName.isRequestedFromViewer, true);
    assert.equal(byTeam.isRequestedFromViewer, false);
    assert.deepEqual(byTeam.teams, ['@admins']);
  });

  test('cannot be reviewed yet if checks fail, are running or it conflicts, and says each reason', () => {
    const review = classifyReviewRequest(
      reviewRequestedPr([askedOfViewer], {
        checks: [checkRun('build', 'FAILURE'), checkRun('test', null)],
        mergeable: 'CONFLICTING',
      }),
      VIEWER,
    );

    assert.equal(review.isReviewableNow, false);
    assert.deepEqual(review.reasons, [
      'failing: build',
      'checks running',
      'merge conflicts',
    ]);
  });

  test('can be reviewed now even though another reviewer requested changes, because your review is still asked for', () => {
    const review = classifyReviewRequest(
      reviewRequestedPr([askedOfViewer], {
        reviewDecision: 'CHANGES_REQUESTED',
        mergeStateStatus: 'BLOCKED',
      }),
      VIEWER,
    );

    assert.equal(review.isReviewableNow, true);
  });
});

describe('isStale - takes a PR - returns whether it has gone untouched for two weeks', () => {
  test('is stale if it was last updated 14 days ago, and not at 13', (t) => {
    t.mock.timers.enable({
      apis: ['Date'],
      now: Date.parse('2026-12-15T10:00:00Z'),
    });

    assert.equal(
      isStale(pullRequest({ updatedAt: '2026-12-01T10:00:00Z' })),
      true,
    );
    assert.equal(
      isStale(pullRequest({ updatedAt: '2026-12-02T10:00:00Z' })),
      false,
    );
  });
});

describe('oldestOpenDays - takes open PRs - returns how many days the longest-open one has been open', () => {
  test('counts from when the oldest PR was opened, skipping PRs cached before the creation time was fetched', (t) => {
    t.mock.timers.enable({
      apis: ['Date'],
      now: Date.parse('2026-12-24T10:00:00Z'),
    });

    assert.equal(
      oldestOpenDays([
        pullRequest({ createdAt: '2026-12-20T10:00:00Z' }),
        pullRequest({ createdAt: '2026-12-01T10:00:00Z' }),
        pullRequest(),
      ]),
      23,
    );
  });

  test('has no answer if no PR carries its creation time', () => {
    assert.equal(oldestOpenDays([pullRequest()]), undefined);
  });
});

type Review = ReviewedPr['reviews']['nodes'][number];

const review = (overrides: Partial<Review> = {}): Review => ({
  state: 'APPROVED',
  submittedAt: '2026-12-01T10:00:00Z',
  author: { login: VIEWER },
  commit: { oid: 'old' },
  ...overrides,
});

const reviewedPr = (reviews: Review[], headRefOid = 'new'): ReviewedPr => ({
  ...pullRequest(),
  headRefOid,
  reviews: { nodes: reviews },
});

describe('updatedSinceReview - takes a PR you reviewed and your login - returns it where commits landed after your latest review', () => {
  test('shows a PR you approved once its head has moved past the commit you approved, because the approval no longer covers what would merge', () => {
    assert.deepEqual(updatedSinceReview(reviewedPr([review()]), VIEWER), {
      pr: reviewedPr([review()]),
      reviewState: 'approved',
      reviewedAt: '2026-12-01T10:00:00Z',
    });
  });

  test('leaves out a PR whose head is still the commit you reviewed', () => {
    assert.equal(
      updatedSinceReview(reviewedPr([review()], 'old'), VIEWER),
      undefined,
    );
  });

  test('judges by your latest review, so a review of the current head hides it even after an earlier one on an older commit', () => {
    const reviews = [
      review({ state: 'CHANGES_REQUESTED' }),
      review({ commit: { oid: 'new' }, submittedAt: '2026-12-02T10:00:00Z' }),
    ];

    assert.equal(updatedSinceReview(reviewedPr(reviews), VIEWER), undefined);
  });

  test('ignores reviews by others and your own unsubmitted draft review', () => {
    const reviews = [
      review({ state: 'CHANGES_REQUESTED' }),
      review({ author: { login: 'other' }, commit: { oid: 'new' } }),
      review({ state: 'PENDING', submittedAt: null, commit: { oid: 'new' } }),
    ];

    assert.equal(
      updatedSinceReview(reviewedPr(reviews), VIEWER)?.reviewState,
      'changes requested',
    );
  });
});
