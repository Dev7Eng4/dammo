import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isFlowJobLockHeld, withFlowJobLock } from './flow-job-lock.js';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('withFlowJobLock', () => {
  test('runs jobs started together one after another', async () => {
    const events: string[] = [];
    const job = (name: string) => async () => {
      events.push(`${name}:start`);
      await sleep(20);
      events.push(`${name}:end`);
      return name;
    };
    const results = await Promise.all([withFlowJobLock('a', job('a')), withFlowJobLock('b', job('b'))]);
    assert.deepEqual(results, ['a', 'b']);
    assert.deepEqual(events, ['a:start', 'a:end', 'b:start', 'b:end']);
  });

  test('a call inside a held job runs straight away', async () => {
    const result = await withFlowJobLock('outer', async () => {
      assert.equal(isFlowJobLockHeld(), true);
      return withFlowJobLock('inner', async () => 'inner done');
    });
    assert.equal(result, 'inner done');
    assert.equal(isFlowJobLockHeld(), false);
  });

  test('a failed job releases the lock', async () => {
    await assert.rejects(withFlowJobLock('fails', async () => { throw new Error('boom'); }), /boom/);
    assert.equal(await withFlowJobLock('next', async () => 'ok'), 'ok');
  });
});
