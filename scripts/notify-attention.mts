// Claude Code hook on Stop and Notification: a Windows toast naming the session, and its VS Code window's taskbar button blinks.
// Skipped when that window is already in front. Each decision is a line in ~/.claude/notify-attention.jsonl.

import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  DELIVER_SCRIPT,
  type HookInput,
  type Toast,
  toastFor,
} from './lib/notify-attention.mts';

const DELIVER_FLAG = '--deliver';
const LOG_FILE = join(homedir(), '.claude', 'notify-attention.jsonl');

function readTranscript(path: string | undefined): string {
  if (!path) return '';
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function log(entry: Record<string, unknown>): void {
  try {
    appendFileSync(
      LOG_FILE,
      `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`,
    );
  } catch {
    // A missing log line must never fail the hook.
  }
}

/** Runs in the hook: decide, hand off to a detached copy of this script, and return at once. */
function hook(): void {
  let input: HookInput;
  try {
    input = JSON.parse(readFileSync(0, 'utf8')) as HookInput;
  } catch {
    return;
  }
  const toast = toastFor(input, readTranscript(input.transcript_path));
  if (!toast) return;
  const child = spawn(
    process.execPath,
    [process.argv[1] ?? '', DELIVER_FLAG, JSON.stringify(toast)],
    { detached: true, stdio: 'ignore' },
  );
  child.unref();
}

/** Runs detached: PowerShell takes over a second, which the turn must not wait for. */
function deliver(toast: Toast): void {
  let outcome: string;
  try {
    outcome = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(DELIVER_SCRIPT, 'utf16le').toString('base64'),
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          NA_TITLE: toast.title,
          NA_BODY: toast.body,
          NA_MARKER: toast.windowMarker,
          WSLENV: [process.env.WSLENV, 'NA_TITLE:NA_BODY:NA_MARKER']
            .filter(Boolean)
            .join(':'),
        },
      },
    ).trim();
  } catch (err) {
    outcome = `error: ${err instanceof Error ? err.message : String(err)}`;
  }
  log({ outcome, ...toast });
}

const deliverIndex = process.argv.indexOf(DELIVER_FLAG);
if (deliverIndex === -1) {
  hook();
} else {
  deliver(JSON.parse(process.argv[deliverIndex + 1] ?? '{}') as Toast);
}
