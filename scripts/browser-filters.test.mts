import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  type BrowserFilters,
  filterActivities,
  filterOpenPrs,
  scopeOf,
} from './lib/browser-filters.mts';
import type { Activity } from './lib/day-activity.mts';
import type {
  OpenPrs,
  PullRequest,
  ReviewPr,
  StagedPr,
} from './lib/open-prs.mts';

const CORE_TEAM = new Set(['teammate']);
const HOME_ONLY: BrowserFilters = { scopes: ['home'], coreTeamsOnly: true };

const pullRequest = (nameWithOwner: string, author: string): PullRequest => ({
  id: `${nameWithOwner}-${author}`,
  number: 1,
  title: `PR by ${author}`,
  url: `https://github.com/${nameWithOwner}/pull/1`,
  isDraft: false,
  updatedAt: '2026-12-01T10:00:00Z',
  baseRefName: 'main',
  author: { __typename: 'User', login: author },
  repository: { nameWithOwner, defaultBranchRef: { name: 'main' } },
});

const authored = (nameWithOwner: string): StagedPr => ({
  pr: pullRequest(nameWithOwner, 'me'),
  stage: 'ready',
  problems: [],
  reasons: [],
});

const reviewRequest = (
  author: string,
  { byName = false, repo = 'helse-sorost/portal' } = {},
): ReviewPr => ({
  pr: pullRequest(repo, author),
  teams: byName ? [] : ['@admin-members'],
  isRequestedFromViewer: byName,
  isReviewableNow: true,
  reasons: [],
});

const openPrs = (parts: Partial<OpenPrs>): OpenPrs => ({
  fetchedAt: '2026-12-01T10:00:00Z',
  viewerLogin: 'me',
  authored: [],
  reviewRequests: [],
  updatedSinceReview: [],
  botReviewCount: 0,
  ...parts,
});

const authors = (reviews: ReviewPr[]) =>
  reviews.map((review) => review.pr.author?.login);

describe('scopeOf - takes a repository - returns whether it is in the home organisation, another internal one, or external', () => {
  test('sorts repositories by their owner', () => {
    assert.equal(scopeOf('helse-sorost/portal'), 'home');
    assert.equal(scopeOf('test-helse-sorost/sandbox'), 'otherInternal');
    assert.equal(scopeOf('someone/library'), 'external');
  });
});

describe('filterOpenPrs - takes open PRs, the chosen filters and the core team logins - returns the PRs the browser shows', () => {
  test('shows only your PRs in the chosen scopes', () => {
    const shown = filterOpenPrs(
      openPrs({
        authored: [
          authored('helse-sorost/portal'),
          authored('test-helse-sorost/sandbox'),
          authored('someone/library'),
        ],
      }),
      { scopes: ['home', 'external'], coreTeamsOnly: true },
      CORE_TEAM,
    );

    assert.deepEqual(
      shown.authored.map(({ pr }) => pr.repository.nameWithOwner),
      ['helse-sorost/portal', 'someone/library'],
    );
  });

  test('with core-team reviews only, shows requests from core team members and requests asked of you by name, and hides team requests from others', () => {
    const shown = filterOpenPrs(
      openPrs({
        reviewRequests: [
          reviewRequest('outsider'),
          reviewRequest('teammate'),
          reviewRequest('stranger', { byName: true }),
        ],
      }),
      HOME_ONLY,
      CORE_TEAM,
    );

    assert.deepEqual(authors(shown.reviewRequests), ['teammate', 'stranger']);
  });

  test('without core-team reviews only, shows every request but still puts core team members first', () => {
    const shown = filterOpenPrs(
      openPrs({
        reviewRequests: [
          reviewRequest('outsider'),
          reviewRequest('stranger', { byName: true }),
          reviewRequest('teammate'),
        ],
      }),
      { scopes: ['home'], coreTeamsOnly: false },
      CORE_TEAM,
    );

    assert.deepEqual(authors(shown.reviewRequests), [
      'teammate',
      'outsider',
      'stranger',
    ]);
  });

  test('hides a request asked of you by name if its repository is outside the chosen scopes, because scopes apply to every view', () => {
    const shown = filterOpenPrs(
      openPrs({
        reviewRequests: [
          reviewRequest('stranger', { byName: true, repo: 'someone/library' }),
        ],
      }),
      HOME_ONLY,
      CORE_TEAM,
    );

    assert.deepEqual(shown.reviewRequests, []);
  });

  test('shows PRs updated since your review in the chosen scopes, whoever wrote them, because you chose to review them', () => {
    const reReview = (repo: string) => ({
      pr: pullRequest(repo, 'outsider'),
      reviewState: 'approved',
      reviewedAt: '2026-12-01T10:00:00Z',
    });

    const shown = filterOpenPrs(
      openPrs({
        updatedSinceReview: [
          reReview('helse-sorost/portal'),
          reReview('someone/library'),
        ],
      }),
      HOME_ONLY,
      CORE_TEAM,
    );

    assert.deepEqual(
      shown.updatedSinceReview.map(({ pr }) => pr.repository.nameWithOwner),
      ['helse-sorost/portal'],
    );
  });
});

describe('filterActivities - takes a day of activities and the chosen filters - returns those in the chosen scopes', () => {
  test('keeps only activity in repositories in the chosen scopes', () => {
    const inRepo = (repo: string): Activity => ({
      time: '2026-12-09T10:00:00Z',
      kind: 'commit',
      repo,
      title: 'Commit',
      url: `https://github.com/${repo}/commit/abc`,
    });

    assert.deepEqual(
      filterActivities(
        [inRepo('helse-sorost/portal'), inRepo('test-helse-sorost/sandbox')],
        HOME_ONLY,
      ).map(({ repo }) => repo),
      ['helse-sorost/portal'],
    );
  });
});
