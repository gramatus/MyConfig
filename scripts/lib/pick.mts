// Lets the person running a script pick an item by typing part of it, in gnist-cli's picker style, and opens it.

import { emitKeypressEvents } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';

import { search } from '@inquirer/prompts';

import { openInBrowser, paint } from './run-log.mts';

export type PickItem = { label: string; description?: string; url: string };

const DEFAULT_PICKER_PAGE_SIZE = 15;

export const PICKER_THEME = {
  prefix: { idle: '', done: paint('green', '✓') },
  icon: { cursor: '>' },
  style: {
    highlight: (text: string) => paint('blue', stripVTControlCharacters(text)),
    description: (text: string) => paint('dim', text),
    help: (text: string) => paint('gray', text),
  },
};

/** Says whether a prompt ended because the person pressed Esc or Backspace, which means "go back". */
export const isPromptAborted = (error: unknown) =>
  error instanceof Error && error.name === 'AbortPromptError';

/** Says whether a prompt ended on Ctrl+C, which means "quit". */
export const isPromptExited = (error: unknown) =>
  error instanceof Error && error.name === 'ExitPromptError';

/** A Ctrl key that leaves the prompt so its owner can run `run`, then show the prompt again. */
export type PromptShortcut = {
  /** The letter as readline names it, such as `f` for Ctrl+F. */
  ctrlKey: string;
  hint: string;
  run: () => Promise<void>;
};

export type BackKeyOptions = {
  /** Asked on each Backspace, before the prompt handles it; a prompt with text to delete answers false while it has some. */
  canBackspaceGoBack?: () => boolean;
  shortcut?: PromptShortcut;
};

type Keypress = { name?: string; ctrl?: boolean } | undefined;

/** Aborts the running prompt on Esc, on Backspace where allowed and on the shortcut, which inquirer itself leaves alone. */
export const abortOnBack = ({
  canBackspaceGoBack = () => true,
  shortcut,
}: BackKeyOptions = {}) => {
  const controller = new AbortController();
  let isShortcutPressed = false;
  emitKeypressEvents(process.stdin);
  const onKeypress = (_: string, key: Keypress) => {
    if (shortcut && key?.ctrl && key.name === shortcut.ctrlKey) {
      isShortcutPressed = true;
      controller.abort();
      return;
    }

    const isBack =
      key?.name === 'escape' ||
      (key?.name === 'backspace' && canBackspaceGoBack());
    if (isBack) {
      controller.abort();
    }
  };
  process.stdin.on('keypress', onKeypress);
  return {
    signal: controller.signal,
    stop: () => process.stdin.off('keypress', onKeypress),
    wasShortcutPressed: () => isShortcutPressed,
  };
};

/** Returns the gray key hint a prompt shows, with the shortcut's hint added where it has one. */
export const keyHint = (keys: string, shortcut?: PromptShortcut) =>
  paint('gray', `(${[keys, shortcut?.hint].filter(Boolean).join(', ')})`);

const searchableText = (item: PickItem) =>
  stripVTControlCharacters(
    `${item.label} ${item.description ?? ''}`,
  ).toLowerCase();

const itemsMatching = (items: PickItem[], term: string | undefined) => {
  const words = (term ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) =>
    words.every((word) => searchableText(item).includes(word)),
  );
};

export type PickOptions = {
  pageSize?: number;
  /** Draws what goes above the picker, before it first shows and again each time it comes back. */
  redraw?: () => void;
  shortcut?: PromptShortcut;
};

/** Shows the items in a picker that narrows as you type, opens each one you pick, and returns on Esc or on Backspace with no filter; Ctrl+C throws. */
export const pickAndOpen = async (
  message: string,
  currentItems: () => PickItem[],
  { pageSize = DEFAULT_PICKER_PAGE_SIZE, redraw, shortcut }: PickOptions = {},
) => {
  if (!process.stdin.isTTY) {
    throw new Error('Picking needs a terminal to type in.');
  }

  let lastTerm: string | undefined;
  let lastOpenedIndex: number | undefined;
  for (;;) {
    redraw?.();
    const items = currentItems();
    const escape = abortOnBack({
      canBackspaceGoBack: () => !lastTerm,
      shortcut,
    });
    try {
      lastOpenedIndex = await search(
        {
          message: `${message} ${keyHint('type to narrow, Enter to open, Esc or Backspace to go back', shortcut)}`,
          pageSize,
          theme: PICKER_THEME,
          default: lastOpenedIndex,
          initialValue: lastTerm,
          source: (term) => {
            lastTerm = term;
            return itemsMatching(items, term).map((item) => ({
              name: item.label,
              value: items.indexOf(item),
              description: item.description,
            }));
          },
        },
        { signal: escape.signal },
      );
      await openInBrowser(items[lastOpenedIndex].url);
    } catch (error) {
      if (!isPromptAborted(error)) {
        throw error;
      }
      if (!escape.wasShortcutPressed()) {
        return;
      }
    } finally {
      escape.stop();
    }

    if (shortcut && escape.wasShortcutPressed()) {
      await shortcut.run();
      // The shortcut may change the items, so an old index can point at another one.
      lastOpenedIndex = undefined;
    }
  }
};
