#!/usr/bin/env node
// Adds MyConfig's packages and init commands to the HA SSH add-on's own config, keeping anything else already there.
// Usage: node scripts/ha-addon-config.mts   (inside the add-on; changes apply at its next start)

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { done, failed } from './lib/run-log.mts';

const SUPERVISOR_URL = 'http://supervisor';
const S6_SUPERVISOR_TOKEN_PATH =
  '/run/s6/container_environment/SUPERVISOR_TOKEN';

const HA_ADDON_PACKAGES = [
  'gcompat',
  'libstdc++',
  'curl',
  'procps',
  'nodejs',
  'npm',
  'ripgrep',
  'fd',
  'tree-sitter-cli',
];

const myConfigRoot = dirname(dirname(fileURLToPath(import.meta.url)));

// Order matters: install-ha.sh links into ~/.claude, so that link has to exist first.
const HA_ADDON_INIT_COMMANDS = [
  'ln -sf /data/.claude /root/.claude',
  `bash ${join(myConfigRoot, 'install-ha.sh')}`,
];

type AddonOptions = Record<string, unknown> & {
  packages?: string[];
  init_commands?: string[];
};

type SupervisorResponse = { result: string; message?: string; data?: unknown };

function readSupervisorToken() {
  const fromEnvironment = process.env.SUPERVISOR_TOKEN;
  if (fromEnvironment) {
    return fromEnvironment;
  }

  if (existsSync(S6_SUPERVISOR_TOKEN_PATH)) {
    return readFileSync(S6_SUPERVISOR_TOKEN_PATH, 'utf8').trim();
  }

  throw new Error(
    'No SUPERVISOR_TOKEN, so this is not running inside a Home Assistant add-on.',
  );
}

async function callSupervisor(
  token: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const response = await fetch(`${SUPERVISOR_URL}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const reply = (await response.json()) as SupervisorResponse;
  if (!response.ok || reply.result !== 'ok') {
    throw new Error(
      `${path} answered ${response.status}: ${reply.message ?? 'no message'}`,
    );
  }

  return reply.data;
}

function readOptions(info: unknown): AddonOptions {
  const options = (info as { options?: unknown } | null)?.options;
  if (typeof options !== 'object' || options === null) {
    throw new Error('/addons/self/info returned no options object.');
  }

  return options as AddonOptions;
}

/** Returns MyConfig's entries first, in their order, then every other entry already present. */
function mergeKeepingExisting(required: string[], existing: string[] = []) {
  return [
    ...required,
    ...existing.filter((entry) => !required.includes(entry)),
  ];
}

const sameList = (left: string[], right: string[] = []) =>
  left.length === right.length &&
  left.every((entry, index) => entry === right[index]);

try {
  const token = readSupervisorToken();
  const current = readOptions(await callSupervisor(token, '/addons/self/info'));
  const packages = mergeKeepingExisting(HA_ADDON_PACKAGES, current.packages);
  const initCommands = mergeKeepingExisting(
    HA_ADDON_INIT_COMMANDS,
    current.init_commands,
  );

  if (
    sameList(packages, current.packages) &&
    sameList(initCommands, current.init_commands)
  ) {
    done(
      'The add-on config already has MyConfig’s packages and init commands.',
    );
  } else {
    await callSupervisor(token, '/addons/self/options', {
      options: { ...current, packages, init_commands: initCommands },
    });
    done('Updated the add-on config. Restart the add-on to apply it.');
  }
} catch (error) {
  failed((error as Error).message);
  process.exit(1);
}
