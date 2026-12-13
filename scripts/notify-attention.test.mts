import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { sessionTitle, toastFor } from './lib/notify-attention.mts';

const line = (entry: Record<string, unknown>) => JSON.stringify(entry);
const aiTitle = (title: string) => line({ type: 'ai-title', aiTitle: title });
const customTitle = (title: string) =>
  line({ type: 'custom-title', customTitle: title });

describe('sessionTitle - takes a transcript - returns the name the session shows', () => {
  test('prefers a rename over a generated title, even one written after it', () => {
    const transcript = [
      aiTitle('Old generated'),
      customTitle('Notifications popup'),
      aiTitle('Newer generated'),
    ].join('\n');
    assert.equal(sessionTitle(transcript), 'Notifications popup');
  });

  test('takes the newest rename where the session was renamed twice', () => {
    const transcript = [customTitle('First'), customTitle('Second')].join('\n');
    assert.equal(sessionTitle(transcript), 'Second');
  });

  test('falls back to the newest generated title where there is no rename', () => {
    const transcript = [aiTitle('First'), aiTitle('Second')].join('\n');
    assert.equal(sessionTitle(transcript), 'Second');
  });

  test('returns nothing for a transcript with no title yet', () => {
    assert.equal(sessionTitle(line({ type: 'user' })), undefined);
  });
});

describe('toastFor - takes a hook payload - returns what the toast says and which window it targets', () => {
  const transcript = customTitle('Notifications popup');
  const cwd = '/repos/internal-developer-portal/.agent-harness';

  test('says Done with the folder and session name when a turn ends', () => {
    assert.deepEqual(toastFor({ hook_event_name: 'Stop', cwd }, transcript), {
      title: '.agent-harness: Notifications popup',
      body: 'Done',
      windowMarker: ' - .agent-harness [',
    });
  });

  test('passes on Claude Code’s own text for a permission prompt', () => {
    const toast = toastFor(
      {
        hook_event_name: 'Notification',
        notification_type: 'permission_prompt',
        message: 'Claude needs your permission to use Edit',
        cwd,
      },
      transcript,
    );
    assert.equal(toast?.body, 'Claude needs your permission to use Edit');
  });

  test('stays silent for other notifications, which would repeat the Stop toast', () => {
    const payload = {
      hook_event_name: 'Notification',
      notification_type: 'idle_prompt',
      cwd,
    };
    assert.equal(toastFor(payload, transcript), undefined);
  });

  test('targets no window when the payload has no working directory', () => {
    const toast = toastFor({ hook_event_name: 'Stop' }, transcript);
    assert.equal(toast?.windowMarker, '');
    assert.equal(toast?.title, 'Notifications popup');
  });
});
