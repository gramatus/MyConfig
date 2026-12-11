import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { sparkline } from './lib/run-log.mts';

describe('sparkline - takes numbers - returns one bar per number scaled to the largest', () => {
  test('draws the largest value as a full bar and smaller ones in proportion', () => {
    assert.equal(sparkline([8, 4, 1]), '█▄▁');
  });

  test('draws zero as a dot, so a day with nothing differs from a quiet day', () => {
    assert.equal(sparkline([0, 1, 0]), '·█·');
  });

  test('draws only dots if every value is zero', () => {
    assert.equal(sparkline([0, 0]), '··');
  });
});
