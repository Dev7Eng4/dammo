import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  youtubeChannelDir,
  youtubeChannelUploadedVideoDir,
  youtubeChannelVideoDir,
  youtubeChannelVideosFile,
} from '../../config/paths.js';
import { videoPrepareRepository } from './video-prepare.repository.js';
import { youtubeChannelsService } from './youtube-channels.service.js';

describe('channel URL change or removal', () => {
  test('drops the uploaded list and keeps prepared videos', () => {
    const channelId = `test-reset-${process.pid}-${Date.now()}`;
    const preparedDir = youtubeChannelVideoDir(channelId, 'prepared-video');
    const uploadedDir = youtubeChannelUploadedVideoDir(channelId, 'uploaded-video');
    try {
      fs.mkdirSync(preparedDir, { recursive: true });
      fs.mkdirSync(uploadedDir, { recursive: true });
      fs.writeFileSync(path.join(preparedDir, 'video.mp4'), 'x');
      fs.writeFileSync(youtubeChannelVideosFile(channelId), '{"videos":[]}');
      videoPrepareRepository.appendItems(channelId, [
        { id: 'prepared-video', videoId: 'prepared-video', title: 'Prepared', status: 'Prepared' },
      ]);

      // Private on purpose: update() would rewrite the real youtube-channels.json.
      (youtubeChannelsService as unknown as { resetUploadedVideos(id: string): void }).resetUploadedVideos(channelId);

      assert.ok(!fs.existsSync(youtubeChannelVideosFile(channelId)));
      assert.ok(!fs.existsSync(uploadedDir));
      assert.ok(fs.existsSync(path.join(preparedDir, 'video.mp4')));
      assert.deepEqual([...videoPrepareRepository.getPreparedVideoIds(channelId)], ['prepared-video']);
    } finally {
      fs.rmSync(youtubeChannelDir(channelId), { recursive: true, force: true });
    }
  });
});
