import path from 'node:path';
import { ensureDataDirs, resolveYoutubeChannelVideoDir } from '../config/paths.js';
import { assertMediaFileComplete } from '../infrastructure/ffmpeg/ffmpeg-probe.js';
import { OUTPUT_VIDEO_BASENAME } from '../modules/video-production/shared/render-core/output-artifacts.constants.js';
import { createYoutubeProductionDestination } from '../modules/video-production/adapters/youtube-production-destination.adapter.js';
import { resolveVideoTypeStrategy } from '../modules/video-production/pipelines/reup-audio/strategies/index.js';
import { collectVisualAssetsFromDisk } from '../modules/video-production/pipelines/reup-audio/steps/assemble-from-prepared.js';
import { findFirstExisting } from '../shared/fs/file-exists.js';
import { createConsoleTaskLogger } from '../modules/video-production/pipelines/reup-audio/task-logger.js';
import type { AssembleContext } from '../modules/video-production/pipelines/reup-audio/video-task.context.js';
import { videoPrepareRepository } from '../modules/youtube-channels/video-prepare.repository.js';
import { youtubeChannelsRepository } from '../modules/youtube-channels/youtube-channels.repository.js';
import { resolveChannelAvatarForVideoAssembly } from '../modules/youtube-channels/resolve-channel-avatar.js';
import type { StoredYoutubeChannelType, YoutubeChannel } from '../modules/youtube-channels/youtube-channels.types.js';
import { formatElapsedMs } from '../shared/timing/step-timer.js';
import { pickReupChannels } from './lib/reup-channel-picker.js';
import { isReupAudioFamilyType } from '../modules/youtube-channels/youtube-channels.types.js';

const ASSEMBLE_VIDEOS_PER_RUN = 1;

const AUDIO_FILE = 'audio.mp3';
/** Thử transcript đã qua LLM trước, fallback về cleaned SRT */
const SUBTITLE_FILES = ['transcript.srt', 'transcript-updated.srt'];

function isReupChannelType(type: StoredYoutubeChannelType): boolean {
  return isReupAudioFamilyType(type) || type === 'reup_video' || type === 'reup';
}

function resolveChannelsFromPick(
  pick: { mode: 'all' } | { mode: 'selected'; channelIds: string[] },
): YoutubeChannel[] {
  const reupChannels = youtubeChannelsRepository.findAll().filter(channel => isReupChannelType(channel.type));

  if (pick.mode === 'all') {
    return reupChannels;
  }

  const selectedIds = new Set(pick.channelIds);
  return reupChannels.filter(channel => selectedIds.has(channel.id));
}

interface AssembleResult {
  channelName: string;
  videoId: string;
  status: 'created' | 'skipped' | 'failed';
  reason?: string;
  outputPath?: string;
}

async function main() {
  ensureDataDirs();

  const pick = await pickReupChannels({ message: 'Chọn kênh để ghép video Prepared' });
  if (pick.mode === 'cancelled') {
    console.log('Đã hủy.');
    return;
  }

  const channels = resolveChannelsFromPick(pick);
  if (channels.length === 0) {
    console.log('Không có reup channel nào được chọn.');
    return;
  }

  console.log(
    `Ghép tối đa ${ASSEMBLE_VIDEOS_PER_RUN} video trên ${channels.length} channel(s) đã chọn...\n`,
  );

  const results: AssembleResult[] = [];
  let processedCount = 0;

  for (const channel of channels) {
    if (processedCount >= ASSEMBLE_VIDEOS_PER_RUN) break;

    const preparedItems = videoPrepareRepository.listByStatus(channel.id, 'Prepared');

    if (preparedItems.length === 0) {
      console.log(`  [skip] ${channel.name}: không có video Prepared`);
      continue;
    }

    if (isReupAudioFamilyType(channel.type) && !channel.reupAudioVideoType) {
      console.log(`  [skip] ${channel.name}: channel reup_audio thiếu reupAudioVideoType`);
      continue;
    }

    const videoType = isReupAudioFamilyType(channel.type) ? channel.reupAudioVideoType! : 'si';

    if (videoType === 'si' && !channel.backgroundFootageSources?.length) {
      console.log(`  [skip] ${channel.name}: không có backgroundFootageSources`);
      continue;
    }

    const destination = await createYoutubeProductionDestination(channel);
    const strategy = resolveVideoTypeStrategy(videoType);
    const backgroundImage = destination.reupAudioBackgroundImage ?? 'one_image';

    for (const item of preparedItems) {
      if (processedCount >= ASSEMBLE_VIDEOS_PER_RUN) break;

      processedCount++;
      console.log(`  [xử lý] ${channel.name} / ${item.videoId} (${videoType})...`);

      const workDir = resolveYoutubeChannelVideoDir(channel.id, item.videoId);
      if (!workDir) {
        const reason = `Không tìm thấy thư mục video: ${item.videoId}`;
        console.log(`    [fail] ${item.videoId}: ${reason}`);
        results.push({ channelName: channel.name, videoId: item.videoId, status: 'failed', reason });
        continue;
      }

      const audioPath = path.join(workDir, AUDIO_FILE);
      const subtitlePath = await findFirstExisting(...SUBTITLE_FILES.map(f => path.join(workDir, f)));

      const missingFiles: string[] = [];
      let audioError: string | null = null;
      try {
        await assertMediaFileComplete(audioPath, { label: AUDIO_FILE });
      } catch (err) {
        audioError = err instanceof Error ? err.message : `Không đọc được ${AUDIO_FILE}`;
      }
      if (!subtitlePath) missingFiles.push(SUBTITLE_FILES.join(' or '));

      if (audioError) {
        console.log(`    [fail] ${item.videoId}: ${audioError}`);
        results.push({ channelName: channel.name, videoId: item.videoId, status: 'failed', reason: audioError });
        continue;
      }

      const fromDisk = await collectVisualAssetsFromDisk(workDir, videoType, backgroundImage);
      missingFiles.push(...fromDisk.missingFiles);

      if (missingFiles.length > 0 || !subtitlePath) {
        const reason = `Thiếu file: ${missingFiles.join(', ')}`;
        console.log(`    [fail] ${item.videoId}: ${reason}`);
        results.push({ channelName: channel.name, videoId: item.videoId, status: 'failed', reason });
        continue;
      }

      try {
        console.log(`    [ghép] ${item.videoId} (${videoType})...`);
        const startedAt = performance.now();

        const log = createConsoleTaskLogger();
        const channelAvatarPath = await resolveChannelAvatarForVideoAssembly(channel.id, {
          enabled: channel.showChannelAvatar,
          onLog: msg => log.info(msg),
        });
        const disclaimerText = channel.disclaimerText?.trim();

        const assembleCtx: AssembleContext = {
          destination,
          videoType,
          workDir,
          audioPath,
          subtitlePath,
          outputBasename: OUTPUT_VIDEO_BASENAME,
          ...(channelAvatarPath ? { channelAvatarPath } : {}),
          showDisclaim: channel.showDisclaimer === true && Boolean(disclaimerText),
          ...(disclaimerText ? { disclaimerText } : {}),
          log,
          stepTimer: { prefix: `[assemble] ${item.videoId}`, onLog: msg => log.info(msg) },
        };

        const readiness = await strategy.canAssemble(assembleCtx, fromDisk.assets);
        if (!readiness.ready) {
          console.log(`    [fail] ${item.videoId}: ${readiness.reason}`);
          results.push({
            channelName: channel.name,
            videoId: item.videoId,
            status: 'failed',
            reason: readiness.reason,
          });
          continue;
        }

        const outputPath = await strategy.assemble(assembleCtx, fromDisk.assets);

        videoPrepareRepository.markCreated(channel.id, item.videoId);
        console.log(`    [ok]   ${item.videoId} → ${outputPath} (tổng ${formatElapsedMs(performance.now() - startedAt)})`);
        results.push({ channelName: channel.name, videoId: item.videoId, status: 'created', outputPath });
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Lỗi không xác định';
        console.log(`    [fail] ${item.videoId}: ${reason}`);
        results.push({ channelName: channel.name, videoId: item.videoId, status: 'failed', reason });
      }
    }
  }

  const created = results.filter(r => r.status === 'created').length;
  const skipped = results.filter(r => r.status === 'skipped').length;
  const failed = results.filter(r => r.status === 'failed').length;

  console.log('');
  if (processedCount === 0) {
    console.log('Không tìm thấy video Prepared nào để ghép trên các channel đã chọn.');
  }
  console.log(`Hoàn tất: ${created} created, ${skipped} skipped, ${failed} failed`);
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
