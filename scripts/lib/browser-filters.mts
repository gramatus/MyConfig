// Narrows the GitHub browser to chosen repository scopes and to review requests from your core teams.

import { cachedFetch, readFreshCache, writeCache } from './cache.mts';
import type { Activity } from './day-activity.mts';
import { runGh } from './github-api.mts';
import {
  CORE_TEAM_SLUGS,
  HOME_ORG,
  OTHER_INTERNAL_ORGS,
} from './github-settings.mts';
import type { OpenPrs, ReviewPr } from './open-prs.mts';

export const SCOPES = {
  home: HOME_ORG,
  otherInternal: 'other-internal',
  external: 'external',
} as const;

export type Scope = keyof typeof SCOPES;
export const SCOPE_ORDER = Object.keys(SCOPES) as Scope[];

export type BrowserFilters = { scopes: Scope[]; coreTeamsOnly: boolean };

const DEFAULT_BROWSER_FILTERS: BrowserFilters = {
  scopes: ['home'],
  coreTeamsOnly: true,
};

const BROWSER_FILTERS_CACHE_KEY = 'browser-filters';
const TEAM_MEMBERS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const scopeOf = (nameWithOwner: string): Scope => {
  const [owner] = nameWithOwner.split('/');
  if (owner === HOME_ORG) {
    return 'home';
  }
  return OTHER_INTERNAL_ORGS.includes(owner) ? 'otherInternal' : 'external';
};

const isInScopes = (filters: BrowserFilters, nameWithOwner: string) =>
  filters.scopes.includes(scopeOf(nameWithOwner));

const isBrowserFilters = (value: unknown): value is BrowserFilters => {
  const candidate = value as Partial<BrowserFilters> | undefined;
  return (
    Array.isArray(candidate?.scopes) &&
    candidate.scopes.every((scope) => scope in SCOPES) &&
    typeof candidate.coreTeamsOnly === 'boolean'
  );
};

/** Returns the filters chosen in the last run, or the defaults where none were saved. */
export const loadBrowserFilters = async () => {
  const saved = await readFreshCache<unknown>(
    BROWSER_FILTERS_CACHE_KEY,
    () => true,
  );
  return isBrowserFilters(saved?.data) ? saved.data : DEFAULT_BROWSER_FILTERS;
};

export const saveBrowserFilters = (filters: BrowserFilters) =>
  writeCache(BROWSER_FILTERS_CACHE_KEY, {
    fetchedAt: new Date().toISOString(),
    data: filters,
  });

const fetchTeamMemberLogins = async (teamSlug: string) =>
  (
    await runGh([
      'api',
      `orgs/${HOME_ORG}/teams/${teamSlug}/members`,
      '--paginate',
      '--jq',
      '.[].login',
    ])
  )
    .split('\n')
    .filter(Boolean);

/** Loads the logins of every core team member, each team cached for a day unless `refresh` is set. */
export const loadCoreTeamLogins = async ({ refresh = false } = {}) => {
  const perTeam = await Promise.all(
    CORE_TEAM_SLUGS.map((teamSlug) =>
      cachedFetch(
        `team-members-${teamSlug}`,
        () => fetchTeamMemberLogins(teamSlug),
        {
          refresh,
          isFresh: (cachedAt) =>
            Date.now() - cachedAt.getTime() < TEAM_MEMBERS_MAX_AGE_MS,
        },
      ),
    ),
  );
  return new Set(perTeam.flatMap(({ data }) => data));
};

const isFromCoreTeam = (
  review: ReviewPr,
  coreTeamLogins: ReadonlySet<string>,
) => coreTeamLogins.has(review.pr.author?.login ?? '');

/** Keeps the PRs in the chosen scopes, and with `coreTeamsOnly` the review requests from core teams or asked of you; core-team PRs sort first. Re-reviews take the scopes only. */
export const filterOpenPrs = (
  openPrs: OpenPrs,
  filters: BrowserFilters,
  coreTeamLogins: ReadonlySet<string>,
) => {
  const authored = openPrs.authored.filter(({ pr }) =>
    isInScopes(filters, pr.repository.nameWithOwner),
  );
  const reviewRequests = openPrs.reviewRequests
    .filter((review) => isInScopes(filters, review.pr.repository.nameWithOwner))
    .filter(
      (review) =>
        !filters.coreTeamsOnly ||
        review.isRequestedFromViewer ||
        isFromCoreTeam(review, coreTeamLogins),
    )
    .toSorted(
      (a, b) =>
        Number(isFromCoreTeam(b, coreTeamLogins)) -
        Number(isFromCoreTeam(a, coreTeamLogins)),
    );
  const updatedSinceReview = openPrs.updatedSinceReview.filter(({ pr }) =>
    isInScopes(filters, pr.repository.nameWithOwner),
  );
  return { authored, reviewRequests, updatedSinceReview };
};

export const filterActivities = (
  activities: Activity[],
  filters: BrowserFilters,
) => activities.filter((activity) => isInScopes(filters, activity.repo));
