import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isRamLow, LOW_RAM_MB, pickWindowToClose } from './muse-ram-guard.js';

const w = (profileId: string, tabIndex: number, retiring = false) => ({ profileId, tabIndex, retiring });

describe('pickWindowToClose', () => {
  test('takes the last window of the profile with the most working windows', () => {
    const windows = [w('A', 0), w('A', 1), w('B', 0), w('B', 1), w('B', 2)];
    assert.deepEqual(pickWindowToClose(windows), w('B', 2));
  });

  test('skips windows already closing', () => {
    const windows = [w('A', 0), w('A', 1), w('A', 2, true), w('B', 0), w('B', 1)];
    assert.deepEqual(pickWindowToClose(windows), w('A', 1));
  });

  test('never the last working window', () => {
    assert.equal(pickWindowToClose([w('A', 0), w('A', 1, true)]), undefined);
    assert.equal(pickWindowToClose([]), undefined);
  });
});

test('isRamLow', () => {
  assert.equal(isRamLow(LOW_RAM_MB - 1), true);
  assert.equal(isRamLow(LOW_RAM_MB + 500), false);
});
