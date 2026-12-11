// The interactive GitHub browser: a stats header that stays on screen, menus in gnist-cli's style, and pickers that open items.

import { checkbox, input, select, Separator } from '@inquirer/prompts';

import {
  type BrowserFilters,
  filterActivities,
  filterOpenPrs,
  loadBrowserFilters,
  loadCoreTeamLogins,
  saveBrowserFilters,
  SCOPE_ORDER,
  SCOPES,
} from './browser-filters.mts';
import { fetchedAgo } from './cache.mts';
import {
  type Activity,
  clockTime,
  countsByKind,
  type DayActivity,
  KINDS,
  lastDays,
  loadDayActivity,
  loadDaysActivity,
  parseDay,
  todayInOslo,
  workPerDay,
} from './day-activity.mts';
import { repoLabel } from './github-api.mts';
import {
  daysSince,
  daysSinceUpdate,
  isStale,
  loadOpenPrs,
  oldestOpenDays,
  type OpenPrs,
  type Problem,
  PROBLEMS,
  RE_REVIEW_MARKER,
  type ReReviewPr,
  REVIEW_MARKER,
  type ReviewPr,
  type Stage,
  STAGE_ORDER,
  type StagedPr,
  STAGES,
} from './open-prs.mts';
import {
  abortOnBack,
  isPromptAborted,
  isPromptExited,
  keyHint,
  pickAndOpen,
  type PickItem,
  type PromptShortcut,
} from './pick.mts';
import { box, failed, paint, sparkline, wait } from './run-log.mts';

export type BrowserStart =
  { view: 'home' } | { view: 'prs' } | { view: 'day'; date: string };

type Session = {
  openPrs: OpenPrs;
  today: DayActivity;
  /** The days before today in the stats box's week, oldest first. */
  pastWeek: DayActivity[];
  filters: BrowserFilters;
  coreTeamLogins: ReadonlySet<string>;
  /** A fetch that failed, shown once above the next menu instead of ending the program. */
  failure?: string;
};

const ENTER_ALTERNATE_SCREEN = '\u001b[?1049h';
const LEAVE_ALTERNATE_SCREEN = '\u001b[?1049l';
const CLEAR_SCREEN = '\u001b[2J\u001b[H';
const DEFAULT_TERMINAL_ROWS = 40;
// The stats box, a view heading and the prompt's own lines take about this many rows.
const ROWS_ABOVE_AND_BELOW_LIST = 14;
const MIN_LIST_ROWS = 5;
const WEEK_DAYS = 7;

const MENU_THEME = {
  prefix: { idle: '', done: paint('green', '✓') },
  icon: { cursor: '>' },
  style: {
    highlight: (text: string) => paint('blue', text),
    description: (text: string) => paint('dim', text),
    help: (text: string) => paint('gray', text),
  },
  indexMode: 'number',
} as const;

const CHECKBOX_THEME = {
  prefix: MENU_THEME.prefix,
  icon: { checked: paint('green', '[X]'), unchecked: '[ ]', cursor: '>' },
  style: { highlight: MENU_THEME.style.highlight },
} as const;

const CORE_TEAMS_ONLY_CHOICE = 'coreTeamsOnly';

const listRows = () =>
  Math.max(
    MIN_LIST_ROWS,
    (process.stdout.rows ?? DEFAULT_TERMINAL_ROWS) - ROWS_ABOVE_AND_BELOW_LIST,
  );

const count = (value: number, style: Parameters<typeof paint>[0]) =>
  value === 0 ? paint('dim', '0') : paint(style, String(value));

/** Returns what the session's filters let through, and how many PRs and activities they hide. */
const visibleWork = (session: Session) => {
  const { authored, reviewRequests, updatedSinceReview } = filterOpenPrs(
    session.openPrs,
    session.filters,
    session.coreTeamLogins,
  );
  const todayActivities = filterActivities(
    session.today.activities,
    session.filters,
  );
  const hiddenCount =
    session.openPrs.authored.length -
    authored.length +
    session.openPrs.reviewRequests.length -
    reviewRequests.length +
    session.openPrs.updatedSinceReview.length -
    updatedSinceReview.length +
    session.today.activities.length -
    todayActivities.length;
  return {
    authored,
    reviewRequests,
    updatedSinceReview,
    todayActivities,
    hiddenCount,
  };
};

const weekStats = (session: Session, todayActivities: Activity[]) =>
  paint(
    'dim',
    `· week ${sparkline(
      workPerDay([
        ...session.pastWeek.map((day) =>
          filterActivities(day.activities, session.filters),
        ),
        todayActivities,
      ]),
    )}`,
  );

const prStatsLine = (authored: StagedPr[]) => {
  const inStage = STAGE_ORDER.map((stage) => {
    const { marker, heading: stageHeading, style } = STAGES[stage];
    const stageCount = authored.filter((staged) => staged.stage === stage);
    return `${paint(style, marker)} ${count(stageCount.length, style)} ${paint('dim', stageHeading.toLowerCase())}`;
  });
  const staleCount = authored.filter(({ pr }) => isStale(pr)).length;
  const oldest = oldestOpenDays(authored.map(({ pr }) => pr));
  const age = oldest === undefined ? '' : ` · oldest ${oldest}d`;
  return `${paint('bold', 'Your PRs ')}  ${paint('bold', String(authored.length))} open  ${inStage.join('  ')}  ${paint('dim', `· ${staleCount} stale${age}`)}`;
};

const reviewStatsLine = (
  reviewRequests: ReviewPr[],
  updatedSinceReview: ReReviewPr[],
  botReviewCount: number,
) => {
  const forYou = reviewRequests.filter(
    (review) => review.isRequestedFromViewer,
  );
  const reviewableNow = forYou.filter((review) => review.isReviewableNow);
  return [
    `${paint('bold', 'Reviews  ')}  ${paint(REVIEW_MARKER.style, REVIEW_MARKER.marker)} ${count(reviewableNow.length, 'green')} you can review now`,
    `${count(forYou.length, REVIEW_MARKER.style)} asked of you`,
    `${count(reviewRequests.length - forYou.length, REVIEW_MARKER.style)} for your teams`,
    `${count(updatedSinceReview.length, RE_REVIEW_MARKER.style)} updated since your review`,
    paint('dim', `${botReviewCount} from bots left out`),
  ].join(paint('dim', ' · '));
};

export const activitySummary = (activities: Activity[]) =>
  activities.length === 0
    ? paint('dim', 'nothing yet')
    : countsByKind(activities)
        .map(({ kind, count: kindCount }) =>
          paint(
            KINDS[kind].style,
            `${KINDS[kind].marker} ${kindCount} ${kindCount === 1 ? KINDS[kind].label : KINDS[kind].plural}`,
          ),
        )
        .join(paint('dim', ' · '));

const checkboxLabel = (isOn: boolean, label: string) =>
  isOn ? `${paint('green', '[X]')} ${label}` : paint('dim', `[ ] ${label}`);

const filterStatsLine = (filters: BrowserFilters, hiddenCount: number) =>
  [
    `${paint('bold', 'Filters  ')}  ${SCOPE_ORDER.map((scope) => checkboxLabel(filters.scopes.includes(scope), SCOPES[scope])).join('  ')}`,
    checkboxLabel(filters.coreTeamsOnly, 'core-team reviews only'),
    paint('dim', `${hiddenCount} hidden`),
  ].join(paint('dim', ' · '));

const drawStats = (session: Session) => {
  const visible = visibleWork(session);
  process.stdout.write(CLEAR_SCREEN);
  box(
    `GitHub · ${session.openPrs.viewerLogin} · PRs fetched ${fetchedAgo(session.openPrs.fetchedAt)}`,
    [
      prStatsLine(visible.authored),
      reviewStatsLine(
        visible.reviewRequests,
        visible.updatedSinceReview,
        session.openPrs.botReviewCount,
      ),
      `${paint('bold', 'Today    ')}  ${activitySummary(visible.todayActivities)}  ${weekStats(session, visible.todayActivities)}`,
      filterStatsLine(session.filters, visible.hiddenCount),
    ],
    'dim',
  );
};

/** Redraws the stats with a view title under them; `styledDetail` keeps its own colours, unlike run-log's dimmed heading detail. */
const drawView = (session: Session, title: string, styledDetail?: string) => {
  drawStats(session);
  if (session.failure) {
    failed(session.failure);
    session.failure = undefined;
  }
  console.log(
    `\n${paint('bold', title)}${styledDetail ? `  ${styledDetail}` : ''}`,
  );
};

type MenuChoice<Value> = {
  name: string;
  value: Value;
  description?: string;
  disabled?: boolean | string;
};

const hasSelectableChoice = <Value,>(
  choices: (MenuChoice<Value> | Separator)[],
) =>
  choices.some((choice) => !(choice instanceof Separator) && !choice.disabled);

const FILTERS_CHANGED = Symbol('filters changed');

const filtersShortcut = (session: Session): PromptShortcut => ({
  ctrlKey: 'f',
  hint: 'Ctrl+F filters',
  run: () => filtersMenu(session),
});

/** Shows a numbered menu under the stats, and returns the choice, undefined on Esc or Back, or FILTERS_CHANGED after Ctrl+F. */
const menu = async <Value,>(
  session: Session,
  title: string,
  menuChoices: (MenuChoice<Value> | Separator)[],
) => {
  // select throws when no choice can be chosen, as when the filters leave nothing.
  const choices: (MenuChoice<Value | undefined> | Separator)[] =
    hasSelectableChoice(menuChoices)
      ? menuChoices
      : [...menuChoices, new Separator(), { name: '← Back', value: undefined }];
  const shortcut = filtersShortcut(session);
  drawView(session, title);
  const escape = abortOnBack({ shortcut });
  try {
    return await select(
      {
        message: keyHint(
          'arrows or a number, Enter to choose, Esc or Backspace to go back',
          shortcut,
        ),
        choices,
        pageSize: listRows(),
        theme: MENU_THEME,
      },
      { signal: escape.signal },
    );
  } catch (error) {
    if (!isPromptAborted(error)) {
      throw error;
    }
    if (!escape.wasShortcutPressed()) {
      return undefined;
    }
  } finally {
    escape.stop();
  }

  await shortcut.run();
  return FILTERS_CHANGED;
};

const countedChoice = <Value,>(
  name: string,
  value: Value,
  itemCount: number,
  description?: string,
): MenuChoice<Value> => ({
  name: `${name}  ${paint('dim', String(itemCount))}`,
  value,
  description,
  disabled: itemCount === 0 ? '(none)' : false,
});

const stackedOn = ({ pr }: StagedPr) =>
  pr.baseRefName !== pr.repository.defaultBranchRef?.name
    ? `on ${pr.baseRefName}`
    : undefined;

const daysAgo = (days: number) => (days === 0 ? 'today' : `${days}d ago`);

const updatedAgo = (days: number) => `updated ${daysAgo(days)}`;

const stagedPrItem = (staged: StagedPr): PickItem => {
  const { marker, style, heading: stageHeading } = STAGES[staged.stage];
  return {
    label: `${paint(style, marker)} ${paint('bold', `${repoLabel(staged.pr.repository.nameWithOwner)}#${staged.pr.number}`)}  ${staged.pr.title}`,
    description: [
      stageHeading,
      ...staged.reasons,
      stackedOn(staged),
      updatedAgo(daysSinceUpdate(staged.pr)),
    ]
      .filter(Boolean)
      .join(' · '),
    url: staged.pr.url,
  };
};

const reviewItem = (review: ReviewPr): PickItem => ({
  label: `${paint(review.isReviewableNow ? 'green' : REVIEW_MARKER.style, REVIEW_MARKER.marker)} ${paint('bold', `${repoLabel(review.pr.repository.nameWithOwner)}#${review.pr.number}`)}  ${review.pr.title}`,
  description: [
    `by ${review.pr.author?.login ?? 'ghost'}`,
    review.isRequestedFromViewer ? 'asked of you' : review.teams.join(', '),
    ...(review.isReviewableNow ? ['ready to review'] : review.reasons),
    updatedAgo(daysSinceUpdate(review.pr)),
  ]
    .filter(Boolean)
    .join(' · '),
  url: review.pr.url,
});

const reReviewItem = (reReview: ReReviewPr): PickItem => ({
  label: `${paint(RE_REVIEW_MARKER.style, RE_REVIEW_MARKER.marker)} ${paint('bold', `${repoLabel(reReview.pr.repository.nameWithOwner)}#${reReview.pr.number}`)}  ${reReview.pr.title}`,
  description: [
    `by ${reReview.pr.author?.login ?? 'ghost'}`,
    `you ${reReview.reviewState} ${daysAgo(daysSince(reReview.reviewedAt))}`,
    updatedAgo(daysSinceUpdate(reReview.pr)),
  ].join(' · '),
  url: reReview.pr.url,
});

const WEEKDAY_FORMAT = new Intl.DateTimeFormat('nb-NO', {
  timeZone: 'Europe/Oslo',
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
});

const activityItem = (activity: Activity, withDay: boolean): PickItem => {
  const kind = KINDS[activity.kind];
  const when = withDay
    ? `${WEEKDAY_FORMAT.format(Date.parse(activity.time))} ${clockTime(activity.time)}`
    : clockTime(activity.time);
  return {
    label: `${paint('dim', when)}  ${paint(kind.style, kind.marker)} ${paint('bold', repoLabel(activity.repo))}  ${activity.title}`,
    description: [kind.label, activity.detail].filter(Boolean).join(' · '),
    url: activity.url,
  };
};

/** Shows a picker that reads its items and detail again each time it comes back, so a filter change shows at once. */
const showList = (
  session: Session,
  title: string,
  currentItems: () => PickItem[],
  currentDetail = () => paint('dim', String(currentItems().length)),
) =>
  pickAndOpen('Open', currentItems, {
    pageSize: listRows(),
    redraw: () => drawView(session, title, currentDetail()),
    shortcut: filtersShortcut(session),
  });

const showStagedPrs = (
  session: Session,
  title: string,
  currentPrs: () => StagedPr[],
) => showList(session, title, () => currentPrs().map(stagedPrItem));

const needingALook = (session: Session) =>
  visibleWork(session).authored.filter(
    (staged) => staged.stage === 'needsAction',
  );

const withProblem = (session: Session, problem: Problem) =>
  needingALook(session).filter((staged) => staged.problems.includes(problem));

const prsByRepo = (session: Session) => {
  const byRepo = new Map<string, StagedPr[]>();
  for (const staged of visibleWork(session).authored) {
    const repo = staged.pr.repository.nameWithOwner;
    byRepo.set(repo, [...(byRepo.get(repo) ?? []), staged]);
  }
  return byRepo;
};

const prsInRepo = (session: Session, repo: string) =>
  (prsByRepo(session).get(repo) ?? []).toSorted(
    (a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage),
  );

const problemMenu = async (session: Session) => {
  for (;;) {
    const choice = await menu<Problem | 'all'>(
      session,
      'PRs that need a look',
      [
        countedChoice('All of them', 'all', needingALook(session).length),
        new Separator(),
        ...(Object.keys(PROBLEMS) as Problem[]).map((problem) =>
          countedChoice(
            PROBLEMS[problem],
            problem,
            withProblem(session, problem).length,
          ),
        ),
      ],
    );
    if (choice === FILTERS_CHANGED) {
      continue;
    }
    if (choice === undefined) {
      return;
    }
    await showStagedPrs(
      session,
      choice === 'all' ? 'PRs that need a look' : PROBLEMS[choice],
      () =>
        choice === 'all' ? needingALook(session) : withProblem(session, choice),
    );
  }
};

const repositoryMenu = async (session: Session) => {
  for (;;) {
    const busiestFirst = [...prsByRepo(session)].toSorted(
      ([, a], [, b]) => b.length - a.length,
    );
    const repo = await menu(
      session,
      'Your open PRs by repository',
      busiestFirst.map(([name, inRepo]) =>
        countedChoice(
          repoLabel(name),
          name,
          inRepo.length,
          STAGE_ORDER.map(
            (stage) =>
              `${STAGES[stage].marker} ${inRepo.filter((staged) => staged.stage === stage).length}`,
          ).join('  '),
        ),
      ),
    );
    if (repo === FILTERS_CHANGED) {
      continue;
    }
    if (repo === undefined) {
      return;
    }
    await showStagedPrs(session, repoLabel(repo), () =>
      prsInRepo(session, repo),
    );
  }
};

const prsMenu = async (session: Session) => {
  for (;;) {
    const { authored } = visibleWork(session);
    const inStage = (stage: Stage) =>
      authored.filter((staged) => staged.stage === stage);
    const stale = authored.filter(({ pr }) => isStale(pr));
    const choice = await menu<Stage | 'all' | 'stale' | 'byRepo'>(
      session,
      'Your open PRs',
      [
        countedChoice('All open PRs', 'all', authored.length),
        new Separator(),
        countedChoice(
          `${paint('red', STAGES.needsAction.marker)} Need a look…`,
          'needsAction',
          inStage('needsAction').length,
          'failing checks, conflicts, changes requested, behind base',
        ),
        countedChoice(
          `${paint('green', STAGES.ready.marker)} Ready to merge`,
          'ready',
          inStage('ready').length,
          'approved, green and no conflicts',
        ),
        countedChoice(
          `${paint('yellow', STAGES.waiting.marker)} Waiting for review or checks`,
          'waiting',
          inStage('waiting').length,
        ),
        countedChoice(
          `${paint('gray', STAGES.draft.marker)} Drafts`,
          'draft',
          inStage('draft').length,
        ),
        countedChoice(
          'Stale',
          'stale',
          stale.length,
          'no update in 14 days or more',
        ),
        new Separator(),
        { name: 'By repository…', value: 'byRepo' },
      ],
    );
    if (choice === FILTERS_CHANGED) {
      continue;
    }
    if (choice === undefined) {
      return;
    }
    if (choice === 'needsAction') {
      await problemMenu(session);
    } else if (choice === 'byRepo') {
      await repositoryMenu(session);
    } else if (choice === 'all') {
      await showStagedPrs(
        session,
        'All your open PRs',
        () => visibleWork(session).authored,
      );
    } else if (choice === 'stale') {
      await showStagedPrs(session, 'Your stale PRs', () =>
        visibleWork(session).authored.filter(({ pr }) => isStale(pr)),
      );
    } else {
      await showStagedPrs(session, STAGES[choice].heading, () =>
        visibleWork(session).authored.filter(
          (staged) => staged.stage === choice,
        ),
      );
    }
  }
};

const reviewLists = (session: Session) => {
  const { reviewRequests } = visibleWork(session);
  const forYou = reviewRequests.filter(
    (review) => review.isRequestedFromViewer,
  );
  return {
    now: {
      title: 'PRs you can review now',
      reviews: forYou.filter((review) => review.isReviewableNow),
    },
    you: { title: 'Review requests asked of you', reviews: forYou },
    teams: {
      title: "Your teams' review requests",
      reviews: reviewRequests.filter((review) => !review.isRequestedFromViewer),
    },
    all: { title: 'All review requests', reviews: reviewRequests },
  };
};

const reviewsMenu = async (session: Session) => {
  for (;;) {
    const lists = reviewLists(session);
    const choice = await menu<keyof typeof lists | 'updated'>(
      session,
      'Reviews',
      [
        countedChoice(
          'You can review now',
          'now',
          lists.now.reviews.length,
          'asked of you, checks green, no conflicts',
        ),
        countedChoice('Asked of you', 'you', lists.you.reviews.length),
        countedChoice('For your teams', 'teams', lists.teams.reviews.length),
        countedChoice('All', 'all', lists.all.reviews.length),
        new Separator(),
        countedChoice(
          `${paint(RE_REVIEW_MARKER.style, RE_REVIEW_MARKER.marker)} Updated since your review`,
          'updated',
          visibleWork(session).updatedSinceReview.length,
          'new commits on PRs you reviewed, with no new request',
        ),
      ],
    );
    if (choice === FILTERS_CHANGED) {
      continue;
    }
    if (choice === undefined) {
      return;
    }
    if (choice === 'updated') {
      await showList(session, 'Updated since your review', () =>
        visibleWork(session).updatedSinceReview.map(reReviewItem),
      );
    } else {
      await showList(session, lists[choice].title, () =>
        reviewLists(session)[choice].reviews.map(reviewItem),
      );
    }
  }
};

/** Runs a fetch, and on failure records it on the session to show above the next menu, returning undefined. */
const fetchOrRecordFailure = async <T,>(
  session: Session,
  fetch: () => Promise<T>,
) => {
  try {
    return await fetch();
  } catch (error) {
    session.failure = (error as Error).message;
    return undefined;
  }
};

const showDays = async (session: Session, dates: string[], title: string) => {
  const days = await fetchOrRecordFailure(session, () =>
    wait('Collecting activity', (update) => loadDaysActivity(dates, update)),
  );
  if (!days) {
    return;
  }

  const allActivities = days.flatMap((day) => day.activities);
  const visibleActivities = () =>
    filterActivities(allActivities, session.filters);
  const oldestFetch = days.map((day) => day.fetchedAt).toSorted()[0] ?? '';
  await showList(
    session,
    title,
    () =>
      visibleActivities().map((activity) =>
        activityItem(activity, dates.length > 1),
      ),
    () =>
      `${activitySummary(visibleActivities())}  ${paint('dim', `· fetched ${fetchedAgo(oldestFetch)}`)}`,
  );
};

const askForDay = async () => {
  let typed = '';
  const escape = abortOnBack({ canBackspaceGoBack: () => !typed });
  try {
    const answer = await input(
      {
        message: 'Which day? (YYYY-MM-DD, yesterday or -<days>)',
        validate: (text) => (parseDay(text) ? true : 'That is not a day.'),
        transformer: (text) => {
          typed = text;
          return text;
        },
        theme: MENU_THEME,
      },
      { signal: escape.signal },
    );
    return parseDay(answer);
  } catch (error) {
    if (isPromptAborted(error)) {
      return undefined;
    }
    throw error;
  } finally {
    escape.stop();
  }
};

const doneWorkMenu = async (session: Session) => {
  for (;;) {
    const [yesterday, today] = lastDays(2);
    const choice = await menu(session, 'Done work', [
      {
        name: `Today  ${paint('dim', String(visibleWork(session).todayActivities.length))}`,
        value: 'today',
      },
      { name: 'Yesterday', value: 'yesterday' },
      { name: `Last ${WEEK_DAYS} days`, value: 'week' },
      { name: 'Pick a day…', value: 'pick' },
    ] as const);
    if (choice === FILTERS_CHANGED) {
      continue;
    }
    if (choice === undefined) {
      return;
    }
    if (choice === 'today') {
      await showDays(session, [today], `Your activity today, ${today}`);
    } else if (choice === 'yesterday') {
      await showDays(
        session,
        [yesterday],
        `Your activity yesterday, ${yesterday}`,
      );
    } else if (choice === 'week') {
      await showDays(
        session,
        lastDays(WEEK_DAYS),
        `Your activity the last ${WEEK_DAYS} days`,
      );
    } else {
      const date = await askForDay();
      if (date) {
        await showDays(session, [date], `Your activity on ${date}`);
      }
    }
  }
};

/** Lets you toggle the scopes and the core-team filter, and saves the choice for later runs; Esc keeps the old one. */
const filtersMenu = async (session: Session) => {
  drawView(session, 'Filters');
  const escape = abortOnBack();
  try {
    const chosen = await checkbox(
      {
        message: keyHint(
          'space to toggle, Enter to save, Esc or Backspace to go back',
        ),
        choices: [
          ...SCOPE_ORDER.map((scope) => ({
            name: SCOPES[scope],
            value: scope,
            checked: session.filters.scopes.includes(scope),
          })),
          new Separator(),
          {
            name: 'core-team reviews only',
            value: CORE_TEAMS_ONLY_CHOICE,
            checked: session.filters.coreTeamsOnly,
            description: 'review requests from core teams, or asked of you',
          },
        ],
        validate: (selected) =>
          selected.some(({ value }) => value !== CORE_TEAMS_ONLY_CHOICE) ||
          'Choose at least one scope.',
        theme: CHECKBOX_THEME,
      },
      { signal: escape.signal },
    );
    session.filters = {
      scopes: SCOPE_ORDER.filter((scope) => chosen.includes(scope)),
      coreTeamsOnly: chosen.includes(CORE_TEAMS_ONLY_CHOICE),
    };
    await saveBrowserFilters(session.filters);
  } catch (error) {
    if (!isPromptAborted(error)) {
      throw error;
    }
  } finally {
    escape.stop();
  }
};

const loadSession = (refresh: boolean): Promise<Session> =>
  wait('Loading your GitHub data', async (update) => {
    const week = lastDays(WEEK_DAYS);
    const [openPrs, today, pastWeek, filters, coreTeamLogins] =
      await Promise.all([
        loadOpenPrs(update, { refresh }),
        loadDayActivity(todayInOslo(), () => {}, { refresh }),
        // Past days stay cached on refresh; a day not yet final fetches again anyway.
        loadDaysActivity(week.slice(0, -1), () => {}),
        loadBrowserFilters(),
        loadCoreTeamLogins({ refresh }),
      ]);
    return { openPrs, today, pastWeek, filters, coreTeamLogins };
  });

const homeMenu = async (session: Session) => {
  for (;;) {
    const choice = await menu(session, 'What do you want to see?', [
      { name: 'My open PRs…', value: 'prs' },
      { name: 'Reviews…', value: 'reviews' },
      { name: 'Done work…', value: 'done' },
      { name: 'Filters…', value: 'filters' },
      new Separator(),
      {
        name: `↻ Refresh`,
        value: 'refresh',
        description: `PRs fetched ${fetchedAgo(session.openPrs.fetchedAt)}, today's activity ${fetchedAgo(session.today.fetchedAt)}`,
      },
      { name: 'Quit', value: 'quit' },
    ] as const);
    if (choice === FILTERS_CHANGED) {
      continue;
    }
    if (choice === undefined || choice === 'quit') {
      return;
    }
    if (choice === 'prs') {
      await prsMenu(session);
    } else if (choice === 'reviews') {
      await reviewsMenu(session);
    } else if (choice === 'done') {
      await doneWorkMenu(session);
    } else if (choice === 'filters') {
      await filtersMenu(session);
    } else {
      const refreshed = await fetchOrRecordFailure(session, () =>
        loadSession(true),
      );
      Object.assign(session, refreshed);
    }
  }
};

const leaveAlternateScreen = () => process.stdout.write(LEAVE_ALTERNATE_SCREEN);

/** Runs the browser full-screen from `start`, then gives the terminal back as it was. */
export const browseGitHub = async (
  start: BrowserStart,
  { refresh = false } = {},
) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      'The browser needs a terminal. Use --print for plain output.',
    );
  }

  process.stdout.write(ENTER_ALTERNATE_SCREEN);
  process.once('exit', leaveAlternateScreen);
  process.once('SIGINT', () => process.exit(130));
  try {
    const session = await loadSession(refresh);
    if (start.view === 'prs') {
      await prsMenu(session);
    } else if (start.view === 'day') {
      await showDays(session, [start.date], `Your activity on ${start.date}`);
    }
    await homeMenu(session);
  } catch (error) {
    if (!isPromptExited(error)) {
      throw error;
    }
  } finally {
    leaveAlternateScreen();
    process.off('exit', leaveAlternateScreen);
  }
};
