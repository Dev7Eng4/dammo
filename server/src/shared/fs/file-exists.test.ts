import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileExists, findFirstExisting } from './file-exists.js';

describe('file-exists', () => {
  test('fileExists and findFirstExisting', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exists-'));
    try {
      const present = path.join(dir, 'b.srt');
      fs.writeFileSync(present, '');
      const missing = path.join(dir, 'a.srt');
      assert.equal(await fileExists(present), true);
      assert.equal(await fileExists(missing), false);
      assert.equal(await findFirstExisting(missing, present), present);
      assert.equal(await findFirstExisting(missing), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
