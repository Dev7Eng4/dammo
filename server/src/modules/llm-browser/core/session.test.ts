import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  clearLlmBrowserSessionPendingBaseline,
  clearLlmBrowserSessionsForProfile,
  getLlmBrowserSession,
  setLlmBrowserSessionStatus,
  upsertLlmBrowserSession,
} from './session.js';

describe('LLM browser session status', () => {
  test('a window closed mid-request: status updates do not throw and do not bring the session back', () => {
    upsertLlmBrowserSession('p1', 'flow');
    setLlmBrowserSessionStatus('p1', 'flow', 'sending');
    clearLlmBrowserSessionsForProfile('p1'); // Chrome window closed

    assert.doesNotThrow(() => setLlmBrowserSessionStatus('p1', 'flow', 'idle'));
    assert.doesNotThrow(() => clearLlmBrowserSessionPendingBaseline('p1', 'flow'));
    assert.equal(getLlmBrowserSession('p1', 'flow'), undefined);
  });

  test('an open session still records its status', () => {
    upsertLlmBrowserSession('p2', 'flow');
    setLlmBrowserSessionStatus('p2', 'flow', 'waiting');
    assert.equal(getLlmBrowserSession('p2', 'flow')?.status, 'waiting');
  });
});
