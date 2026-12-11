// Console output for the MyConfig scripts, after gnist-cli's RunLog: a script calls these and never builds styling itself.

import { spawn } from 'node:child_process';
import { stripVTControlCharacters, styleText } from 'node:util';

export type Style = Parameters<typeof styleText>[0];

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const SPINNER_INTERVAL_MS = 80;
const DEFAULT_TERMINAL_WIDTH = 120;

/** Styles text for stdout, and leaves it plain where stdout is piped or NO_COLOR is set. */
export const paint = (style: Style, text: string) => styleText(style, text);

const paintForStderr = (style: Style, text: string) =>
  styleText(style, text, { stream: process.stderr });

export const done = (text: string) =>
  console.error(`${paintForStderr('green', '✓')} ${text}`);

export const failed = (text: string) =>
  console.error(`${paintForStderr('red', '✗')} ${text}`);

export const warn = (text: string) =>
  console.error(`${paintForStderr('yellow', '!')} ${text}`);

export const visibleWidth = (text: string) =>
  stripVTControlCharacters(text).length;

export const terminalWidth = () =>
  process.stdout.columns ?? DEFAULT_TERMINAL_WIDTH;

/** Shortens plain text to `width` characters, ending it with an ellipsis where it was cut. */
export const truncate = (text: string, width: number) =>
  text.length <= width ? text : `${text.slice(0, Math.max(0, width - 1))}…`;

export const padVisible = (text: string, width: number) =>
  text + ' '.repeat(Math.max(0, width - visibleWidth(text)));

/** Makes text a clickable link in terminals that support OSC 8, and leaves it plain when piped. */
export const link = (text: string, url: string) =>
  process.stdout.isTTY ? `\u001b]8;;${url}\u0007${text}\u001b]8;;\u0007` : text;

export const heading = (text: string, detail?: string) =>
  console.log(
    `\n${paint('bold', text)}${detail ? ` ${paint('dim', detail)}` : ''}`,
  );

/** Draws lines in a rounded box titled `title`. */
export const box = (title: string, lines: string[], borderStyle?: Style) => {
  const border = (text: string) =>
    borderStyle ? paint(borderStyle, text) : text;
  const innerWidth = Math.max(
    visibleWidth(title) + 2,
    ...lines.map(visibleWidth),
  );
  const titleBar = `─ ${title} ${'─'.repeat(innerWidth - visibleWidth(title) - 2)}`;
  console.log(border(`╭${titleBar}─╮`));
  for (const line of lines) {
    console.log(
      `${border('│')} ${padVisible(line, innerWidth)} ${border('│')}`,
    );
  }
  console.log(border(`╰${'─'.repeat(innerWidth + 2)}╯`));
};

const SPARK_BARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

/** Draws one bar per value, scaled to the largest, with a dot for zero so an empty day differs from a quiet one. */
export const sparkline = (values: number[]) => {
  const largest = Math.max(0, ...values);
  return values
    .map((value) =>
      value === 0
        ? '·'
        : SPARK_BARS[Math.ceil((value / largest) * SPARK_BARS.length) - 1],
    )
    .join('');
};

export type Column = { header: string; align?: 'left' | 'right' };

/** Draws rows under `columns` in a table with rounded borders; cells may carry styling. */
export const table = (columns: Column[], rows: string[][]) => {
  const widths = columns.map((column, index) =>
    Math.max(
      visibleWidth(column.header),
      ...rows.map((row) => visibleWidth(row[index] ?? '')),
    ),
  );
  const cell = (text: string, index: number) => {
    const gap = ' '.repeat(widths[index] - visibleWidth(text));
    return columns[index].align === 'right' ? gap + text : text + gap;
  };
  const rule = (left: string, middle: string, right: string) =>
    paint(
      'dim',
      `${left}${widths.map((width) => '─'.repeat(width + 2)).join(middle)}${right}`,
    );
  const line = (cells: string[]) =>
    `${paint('dim', '│')} ${cells.map(cell).join(` ${paint('dim', '│')} `)} ${paint('dim', '│')}`;

  console.log(rule('╭', '┬', '╮'));
  console.log(line(columns.map((column) => paint('bold', column.header))));
  console.log(rule('├', '┼', '┤'));
  for (const row of rows) {
    console.log(line(row));
  }
  console.log(rule('╰', '┴', '╯'));
};

const canRedrawStderr = () =>
  Boolean(process.stderr.isTTY) && process.env.TERM !== 'dumb';

const showCursor = () => process.stderr.write('\u001b[?25h');

/**
 * Shows a spinner beside `status` on stderr while `work` runs, and lets the work change the text.
 * @remarks Piped stderr cannot be redrawn, so it gets the first status as a line of its own and none of the changes.
 */
export const wait = async <T,>(
  status: string,
  work: (update: (status: string) => void) => Promise<T>,
): Promise<T> => {
  if (!canRedrawStderr()) {
    console.error(status);
    return work(() => {});
  }

  let current = status;
  let frame = 0;
  const draw = () => {
    const spinner = paintForStderr(
      'blue',
      SPINNER_FRAMES[frame++ % SPINNER_FRAMES.length],
    );
    const width = (process.stderr.columns ?? DEFAULT_TERMINAL_WIDTH) - 3;
    process.stderr.write(`\r\u001b[2K${spinner} ${truncate(current, width)}`);
  };

  process.stderr.write('\u001b[?25l');
  process.once('exit', showCursor);
  draw();
  const timer = setInterval(draw, SPINNER_INTERVAL_MS);
  try {
    return await work((next) => {
      current = next;
    });
  } finally {
    clearInterval(timer);
    process.stderr.write('\r\u001b[2K');
    showCursor();
  }
};

/** Runs `work` behind a spinner, then marks the step done with what `summary` makes of the result. */
export const step = async <T,>(
  activity: string,
  work: (update: (status: string) => void) => Promise<T>,
  summary: (result: T) => string = () => activity,
) => {
  try {
    const result = await wait(`${activity}…`, work);
    done(summary(result));
    return result;
  } catch (error) {
    failed(activity);
    throw error;
  }
};

/** Runs `work` on every item with at most `limit` running at once, keeping the results in item order. */
export const mapWithConcurrency = async <Item, Result>(
  items: Item[],
  limit: number,
  work: (item: Item) => Promise<Result>,
) => {
  const results: Result[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
};

// WSL reaches rundll32.exe through interop when wslview and xdg-open are missing.
const URL_OPENERS: [string, string[]][] = [
  ['wslview', []],
  ['xdg-open', []],
  ['rundll32.exe', ['url.dll,FileProtocolHandler']],
];

const tryOpener = (program: string, args: string[], url: string) =>
  new Promise<boolean>((resolve) => {
    const child = spawn(program, [...args, url], {
      stdio: 'ignore',
      detached: true,
    });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });

/** Opens `url` in the default browser, in WSL too. */
export const openInBrowser = async (url: string) => {
  for (const [program, args] of URL_OPENERS) {
    if (await tryOpener(program, args, url)) {
      return true;
    }
  }
  warn(`Could not open a browser. The address is ${url}`);
  return false;
};
