// Lets the person running a script pick an item by typing part of it, in gnist-cli's picker style, and opens it.

import { emitKeypressEvents } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';

import { search } from '@inquirer/prompts';

import { openInBrowser, paint } from './run-log.mts';

export type PickItem = { label: string; description?: string; url: string };

const PICKER_PAGE_SIZE = 15;

const PICKER_THEME = {
  prefix: { idle: '', done: paint('green', '✓') },
  icon: { cursor: '>' },
  style: {
    highlight: (text: string) => paint('blue', stripVTControlCharacters(text)),
    description: (text: string) => paint('dim', text),
    help: (text: string) => paint('gray', text),
  },
};

const isPromptClosed = (error: unknown) =>
  error instanceof Error &&
  (error.name === 'AbortPromptError' || error.name === 'ExitPromptError');

/** Aborts the running prompt on Esc, which inquirer itself leaves alone. */
const abortOnEscape = () => {
  const controller = new AbortController();
  emitKeypressEvents(process.stdin);
  const onKeypress = (_: string, key: { name?: string } | undefined) => {
    if (key?.name === 'escape') {
      controller.abort();
    }
  };
  process.stdin.on('keypress', onKeypress);
  return {
    signal: controller.signal,
    stop: () => process.stdin.off('keypress', onKeypress),
  };
};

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

/** Shows `items` in a picker that narrows as you type, opens each one you pick, and returns on Esc or Ctrl+C. */
export const pickAndOpen = async (message: string, items: PickItem[]) => {
  if (!process.stdin.isTTY) {
    throw new Error('Picking needs a terminal to type in.');
  }

  for (;;) {
    const escape = abortOnEscape();
    try {
      const url = await search(
        {
          message: `${message} ${paint('gray', '(type to narrow, Enter to open, Esc to quit)')}`,
          pageSize: PICKER_PAGE_SIZE,
          theme: PICKER_THEME,
          source: (term) =>
            itemsMatching(items, term).map((item) => ({
              name: item.label,
              value: item.url,
              description: item.description,
            })),
        },
        { signal: escape.signal },
      );
      await openInBrowser(url);
    } catch (error) {
      if (isPromptClosed(error)) {
        return;
      }
      throw error;
    } finally {
      escape.stop();
    }
  }
};
