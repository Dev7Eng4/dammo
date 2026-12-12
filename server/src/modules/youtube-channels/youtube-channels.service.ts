import { errorMessage } from '../../shared/error-message.js';
import { AppError } from '../../shared/http/errors.js';
import { generateId } from '../../shared/id.js';
import {
  parseSourceUrl,
  parseYoutubeChannelUrl,
  canonicalizeSourceUrl,
  buildMinimalName,
} from '../../shared/platform/url-parser.js';
import { paginate } from '../../shared/types/pagination.js';
import { fetchYoutubeChannelMetadata } from '../../infrastructure/youtube/youtube-channel-fetcher.js';
import { fetchAllYoutubeChannelVideos } from '../../infrastructure/youtube/youtube-channel-videos-fetcher.js';
import { fetchYoutubeVideoComments } from '../../infrastructure/youtube/youtube-video-comments-fetcher.js';
import type { YoutubeVideoComment } from '../../infrastructure/youtube/youtube-comment.types.js';
import type { YoutubeChannelVideo } from '../../infrastructure/youtube/youtube-channel.types.js';
import { mailAccountsRepository } from '../mail-accounts/mail-accounts.repository.js';
import { mailAccountsService } from '../mail-accounts/mail-accounts.service.js';
import { nichesService } from '../niches/niches.service.js';
import { sourceChannelsRepository } from '../source-channels/source-channels.repository.js';
import {
  listTrendSourceVideos,
  TREND_CLUSTER_IDS,
  trendVideoIdsClaimedByOthers,
} from '../brains/trend-source-videos.js';
import { youtubeApiKeyService } from './youtube-api-key.service.js';
import { youtubeChannelsRepository } from './youtube-channels.repository.js';
import { youtubeChannelVideosRepository } from './youtube-channel-videos.repository.js';
import { videoProductionService } from '../video-production/video-production.service.js';
import { listUploadedFolderVideos } from './list-uploaded-folder-videos.js';
import { isMissingTitleOrThumbnail } from './inspect-video-assets.js';
import { mergeChannelVideos } from './merge-channel-videos.js';
import { videoPrepareRepository } from './video-prepare.repository.js';
import {
  resolveBackgroundFootageNamesOnly,
  resolveSourceChannelNamesOnly,
  resolveSourceChannelsByIds,
  resolveSourceNamesForChannel,
} from './youtube-channel-sources.js';
import { sourceCatalogAdapter } from '../video-production/adapters/source-catalog.adapter.js';
import { normalizeChannelLanguage } from './channel-language.js';
import { normalizeUploadSchedule } from './upload-schedule.js';
import { assertValidThumbnailStyleKey, parseMascotCandidateCountFromStyleKey } from '../prompts/thumbnail-styles.js';
import { assertValidCaptionStyleKey } from '../video-production/shared/render-core/caption-styles.js';
import { resolveAiSceneDensityMaxSec } from '../video-production/shared/ai-video/ai-video.constants.js';
import { LOCAL_STOCK_SENTINEL } from '../video-production/shared/stock-background/stock-background.constants.js';
import { validateReupAudioVisualStyleId } from './reup-audio-visual-style.js';
import { getNextYoutubePublishSlot } from '../youtube-upload/publish-schedule.js';
import {
  moveYoutubeChannelVideoBetweenChannels,
  resolveYoutubeChannelVideoDir,
  youtubeChannelUploadsDir,
  youtubeChannelVideoDir,
} from '../../config/paths.js';
import type { VideoPrepareItem } from './video-prepare.types.js';
import fs from 'node:fs';
import path from 'node:path';
import { thumbnailBackgroundsService } from './thumbnail-backgrounds.service.js';
import { assetsService } from '../assets/assets.service.js';
import { channelAvatarsService, channelMascotImagesService } from './channel-avatars.service.js';
import { parseSmallVideoGroupId, OVERLAY_AUTO_SENTINEL } from '../video-production/shared/render-core/canvas.constants.js';
import { celebritiesService } from '../celebrities/celebrities.service.js';
import { smallVideoGroupsService } from '../small-video-groups/small-video-groups.service.js';
import type {
  AiSceneDensityMaxSec,
  CaptionStyleKey,
  CreateYoutubeChannelInput,
  MonetizationStatus,
  ReupAudioBackgroundImage,
  ReupAudioVideoType,
  UpdateYoutubeChannelInput,
  VideoCreationOrder,
  SourceMode,
  YoutubeChannel,
  YoutubeChannelStats,
  YoutubeChannelType,
  RemakeAutoConfig,
} from './youtube-channels.types.js';
import { isAiSceneVideoType } from './youtube-channels.types.js';
import { isReupAudioFamilyType } from './youtube-channels.types.js';
import { listReadyScripts } from '../script-remake/remake-ready.js';

const STALE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function filterChannels(
  channels: YoutubeChannel[],
  type?: YoutubeChannelType,
  monetization?: MonetizationStatus,
  query?: string,
): YoutubeChannel[] {
  let results = channels;

  if (type) {
    results = results.filter((c) => c.type === type);
  }

  if (monetization) {
    results = results.filter((c) => c.monetizationStatus === monetization);
  }

  if (query?.trim()) {
    const q = query.trim().toLowerCase();
    results = results.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.handle.toLowerCase().includes(q) ||
        c.niche.toLowerCase().includes(q) ||
        c.linkedEmail.toLowerCase().includes(q) ||
        c.contentProjectId.toLowerCase().includes(q),
    );
  }

  return results;
}

function isStale(channel: YoutubeChannel): boolean {
  if (!channel.lastUploadAt) return true;
  return Date.now() - new Date(channel.lastUploadAt).getTime() > STALE_THRESHOLD_MS;
}

function defaultChannelName(linkedEmail: string): string {
  if (!linkedEmail || linkedEmail.toLowerCase() === 'default') return 'Channel';
  return linkedEmail.split('@')[0] || 'Channel';
}

function buildProjectId(handle: string): string {
  const slug = handle.replace(/^@/, '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase();
  return `PRJ-${slug || 'NEW'}`;
}

function requireSourceWithPurpose(
  sourceId: string,
  purpose: 'reup' | 'background_footage',
  fieldLabel: string,
): void {
  const source = sourceChannelsRepository.findById(sourceId);
  if (!source) {
    throw new AppError('Source channel not found', 404, 'SOURCE_NOT_FOUND');
  }
  if (source.purpose !== purpose) {
    throw new AppError(
      `${fieldLabel} must be a source channel with purpose "${purpose}"`,
      400,
      'INVALID_SOURCE_PURPOSE',
    );
  }
}

type ChannelConfigInput = Pick<
  CreateYoutubeChannelInput,
  | 'mailAccountId'
  | 'type'
  | 'language'
  | 'sourceChannels'
  | 'sourceMode'
  | 'trendClusters'
  | 'remakeAuto'
  | 'videoCreationOrder'
  | 'backgroundFootageSources'
  | 'thumbnailStyleKey'
  | 'captionStyleKey'
  | 'reupAudioVideoType'
  | 'reupAudioVisualStyleId'
  | 'reupAudioBackgroundImage'
  | 'celebrityId'
  | 'aiSceneDensityMaxSec'
  | 'useReferenceImage'
  | 'showAudioBar'
  | 'audioBarFile'
  | 'showChannelAvatar'
  | 'mascotThumbnailCandidates'
  | 'showSubscribe'
  | 'showSmallVideo'
  | 'smallVideoFile'
  | 'subscribeFile'
  | 'showDisclaimer'
  | 'disclaimerText'
  | 'descriptionDisclaimerText'
  | 'uploadFrequency'
  | 'publishTimes'
>;

/** Drops empty fields so the stored object only holds what differs from the defaults. */
function cleanRemakeAuto(input: RemakeAutoConfig): RemakeAutoConfig {
  return {
    ...(input.enabled === false ? { enabled: false } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.promptSetId?.trim() ? { promptSetId: input.promptSetId.trim() } : {}),
    ...(input.voicePresetId?.trim() ? { voicePresetId: input.voicePresetId.trim() } : {}),
    ...(input.speedScale && input.speedScale !== 1 ? { speedScale: input.speedScale } : {}),
  };
}

function isReupChannelType(type: YoutubeChannelType): boolean {
  return isReupAudioFamilyType(type) || type === 'reup_video';
}

function isReupAudioChannelType(type: YoutubeChannelType): boolean {
  return isReupAudioFamilyType(type);
}

function normalizeSourceIds(ids: string[] | undefined): string[] {
  return [...new Set((ids ?? []).map(id => id.trim()).filter(Boolean))];
}

/** Existing celebrity that has media (only `kind` media when given); returns its id. */
function resolveCelebrityWithMedia(celebrityId: string, kind?: 'image' | 'video'): string {
  celebritiesService.getById(celebrityId);
  const media = celebritiesService
    .listMedia(celebrityId)
    .filter(item => kind === undefined || item.kind === kind);
  if (media.length === 0) {
    throw new AppError(
      `Selected celebrity has no ${kind === 'image' ? 'images' : 'images or videos'}`,
      400,
      'CELEBRITY_MEDIA_EMPTY',
    );
  }
  return celebrityId;
}

function validateChannelConfig(input: ChannelConfigInput): {
  linkedEmail: string;
  sourceChannels: string[];
  sourceMode: SourceMode;
  trendClusters?: string[];
  remakeAuto?: RemakeAutoConfig;
  uploadSchedule: string[];
  videoCreationOrder?: VideoCreationOrder;
  backgroundFootageSources?: string[];
  thumbnailStyleKey?: string;
  captionStyleKey?: CaptionStyleKey;
  reupAudioVideoType?: ReupAudioVideoType;
  reupAudioVisualStyleId?: string;
  reupAudioBackgroundImage?: ReupAudioBackgroundImage;
  celebrityId?: string;
  aiSceneDensityMaxSec?: AiSceneDensityMaxSec;
  useReferenceImage?: boolean;
  showAudioBar?: boolean;
  audioBarFile?: string;
  showChannelAvatar?: boolean;
  mascotThumbnailCandidates?: number;
  showSubscribe?: boolean;
  showSmallVideo?: boolean;
  smallVideoFile?: string;
  subscribeFile?: string;
  showDisclaimer?: boolean;
  disclaimerText?: string;
  descriptionDisclaimerText?: string;
} {
  let linkedEmail = 'Default';
  if (input.mailAccountId && input.mailAccountId.toLowerCase() !== 'default') {
    const mailAccount = mailAccountsRepository.findById(input.mailAccountId);
    if (!mailAccount) {
      throw new AppError('Mail account not found', 404, 'MAIL_NOT_FOUND');
    }
    linkedEmail = mailAccount.email;
  }

  const sourceMode: SourceMode =
    isReupChannelType(input.type) && input.sourceMode === 'trend_brain' ? 'trend_brain' : 'channels';
  const sourceChannels = sourceMode === 'trend_brain' ? [] : normalizeSourceIds(input.sourceChannels);
  const trendClusters =
    sourceMode === 'trend_brain'
      ? [...new Set((input.trendClusters ?? []).filter(id => TREND_CLUSTER_IDS.includes(id)))]
      : [];

  if (isReupChannelType(input.type) && sourceMode === 'channels') {
    if (sourceChannels.length === 0) {
      throw new AppError('Reup channels require at least one source channel', 400, 'VALIDATION_ERROR');
    }
  }

  for (const sourceId of sourceChannels) {
    const source = sourceChannelsRepository.findById(sourceId);
    if (!source) {
      throw new AppError('Source channel not found', 404, 'SOURCE_NOT_FOUND');
    }
  }

  let backgroundFootageSources = normalizeSourceIds(input.backgroundFootageSources);
  if (backgroundFootageSources.includes(LOCAL_STOCK_SENTINEL)) {
    backgroundFootageSources = [LOCAL_STOCK_SENTINEL];
  } else {
    for (const sourceId of backgroundFootageSources) {
      requireSourceWithPurpose(sourceId, 'background_footage', 'Background footage');
    }
  }

  const uploadSchedule = normalizeUploadSchedule(input.publishTimes);

  const thumbnailStyleKey = assertValidThumbnailStyleKey(
    input.thumbnailStyleKey,
    input.language,
    false,
  );

  let reupAudioVideoType: ReupAudioVideoType | undefined;
  let reupAudioVisualStyleId: string | undefined;
  let reupAudioBackgroundImage: ReupAudioBackgroundImage | undefined;
  let celebrityId: string | undefined;
  let aiSceneDensityMaxSec: AiSceneDensityMaxSec | undefined;
  let useReferenceImage: boolean | undefined;
  let showAudioBar: boolean | undefined;
  let audioBarFile: string | undefined;
  let showSmallVideo: boolean | undefined;
  let smallVideoFile: string | undefined;
  let showSubscribe: boolean | undefined;
  let subscribeFile: string | undefined;
  let captionStyleKey: CaptionStyleKey | undefined;
  const disclaimerText = input.disclaimerText?.trim();
  const descriptionDisclaimerText = input.descriptionDisclaimerText?.trim();
  const showDisclaimer = input.showDisclaimer === true;
  const showChannelAvatar = input.showChannelAvatar === true;

  if (isReupAudioChannelType(input.type)) {
    if (!input.reupAudioVideoType) {
      throw new AppError('Video type is required for Reup Audio channels', 400, 'VALIDATION_ERROR');
    }
    reupAudioVideoType = input.reupAudioVideoType;
    useReferenceImage = input.useReferenceImage === true;

    if (isAiSceneVideoType(input.reupAudioVideoType)) {
      if (!input.reupAudioVisualStyleId?.trim()) {
        throw new AppError('Video style is required for Animate Images (AI)', 400, 'VALIDATION_ERROR');
      }
      validateReupAudioVisualStyleId(
        input.reupAudioVideoType,
        input.reupAudioVisualStyleId.trim(),
        input.language,
      );
      reupAudioVisualStyleId = input.reupAudioVisualStyleId.trim();
      aiSceneDensityMaxSec = resolveAiSceneDensityMaxSec(input.aiSceneDensityMaxSec);

      /* Optional: celebrity-wisdom channels show one of its images on a black background. */
      const selectedCelebrityId = input.celebrityId?.trim();
      if (selectedCelebrityId) {
        celebrityId = resolveCelebrityWithMedia(selectedCelebrityId, 'image');
      }
    } else if (input.reupAudioVideoType === 'si') {
      if (!input.reupAudioBackgroundImage) {
        throw new AppError(
          'Background image is required for Stock Video + Image',
          400,
          'VALIDATION_ERROR',
        );
      }
      reupAudioBackgroundImage = input.reupAudioBackgroundImage;

      if (input.reupAudioBackgroundImage === 'celebrity') {
        const selectedCelebrityId = input.celebrityId?.trim();
        if (!selectedCelebrityId) {
          throw new AppError(
            'Celebrity is required when background image mode is celebrity',
            400,
            'VALIDATION_ERROR',
          );
        }
        celebrityId = resolveCelebrityWithMedia(selectedCelebrityId);
      }

      const selectedAudioBar = input.audioBarFile?.trim();
      if (selectedAudioBar === OVERLAY_AUTO_SENTINEL) {
        audioBarFile = OVERLAY_AUTO_SENTINEL;
        showAudioBar = true;
      } else if (selectedAudioBar) {
        assetsService.getAsset('audioBar', selectedAudioBar);
        audioBarFile = selectedAudioBar;
        showAudioBar = true;
      } else {
        showAudioBar = input.showAudioBar === true;
      }

      const selectedSubscribe = input.subscribeFile?.trim();
      if (selectedSubscribe === OVERLAY_AUTO_SENTINEL) {
        subscribeFile = OVERLAY_AUTO_SENTINEL;
        showSubscribe = true;
      } else if (selectedSubscribe) {
        assetsService.getAsset('subscribe', selectedSubscribe);
        subscribeFile = selectedSubscribe;
        showSubscribe = true;
      } else {
        showSubscribe = false;
      }

      const needsVisualStyle =
        input.reupAudioBackgroundImage === 'multi_image' || input.useReferenceImage === true;
      if (needsVisualStyle) {
        if (!input.reupAudioVisualStyleId?.trim()) {
          throw new AppError(
            'Video style is required for Stock Video + multi image / reference images',
            400,
            'VALIDATION_ERROR',
          );
        }
        validateReupAudioVisualStyleId(
          input.reupAudioVideoType,
          input.reupAudioVisualStyleId.trim(),
          input.language,
        );
        reupAudioVisualStyleId = input.reupAudioVisualStyleId.trim();
      } else if (input.reupAudioVisualStyleId?.trim()) {
        validateReupAudioVisualStyleId(
          input.reupAudioVideoType,
          input.reupAudioVisualStyleId.trim(),
          input.language,
        );
        reupAudioVisualStyleId = input.reupAudioVisualStyleId.trim();
      }

      if (input.reupAudioBackgroundImage === 'multi_image') {
        aiSceneDensityMaxSec = resolveAiSceneDensityMaxSec(input.aiSceneDensityMaxSec);
      }
    }

    const selectedSmallVideo = input.smallVideoFile?.trim();
    if (selectedSmallVideo === OVERLAY_AUTO_SENTINEL) {
      smallVideoFile = OVERLAY_AUTO_SENTINEL;
      showSmallVideo = true;
    } else if (selectedSmallVideo) {
      const groupId = parseSmallVideoGroupId(selectedSmallVideo);
      if (groupId) {
        smallVideoGroupsService.getById(groupId);
        const media = smallVideoGroupsService.listMedia(groupId);
        if (media.length === 0) {
          throw new AppError(
            'Selected small video group has no clips',
            400,
            'SMALL_VIDEO_GROUP_EMPTY',
          );
        }
        smallVideoFile = selectedSmallVideo;
        showSmallVideo = true;
      } else {
        assetsService.getAsset('smallVideo', selectedSmallVideo);
        smallVideoFile = selectedSmallVideo;
        showSmallVideo = true;
      }
    } else {
      showSmallVideo = input.showSmallVideo === true;
    }

    if (useReferenceImage && !reupAudioVisualStyleId) {
      throw new AppError(
        'Video style is required when using reference images',
        400,
        'VALIDATION_ERROR',
      );
    }
    captionStyleKey = assertValidCaptionStyleKey(input.captionStyleKey);
  }

  return {
    linkedEmail,
    sourceChannels,
    sourceMode,
    ...(trendClusters.length > 0 ? { trendClusters } : {}),
    ...(input.type === 'remake_video' && input.remakeAuto ? { remakeAuto: cleanRemakeAuto(input.remakeAuto) } : {}),
    uploadSchedule,
    ...(isReupChannelType(input.type)
      ? { videoCreationOrder: input.videoCreationOrder ?? 'oldest_first' }
      : {}),
    ...(backgroundFootageSources.length > 0 ? { backgroundFootageSources } : {}),
    ...(thumbnailStyleKey ? { thumbnailStyleKey } : {}),
    ...(captionStyleKey ? { captionStyleKey } : {}),
    ...(reupAudioVideoType ? { reupAudioVideoType } : {}),
    ...(reupAudioVisualStyleId ? { reupAudioVisualStyleId } : {}),
    ...(reupAudioBackgroundImage ? { reupAudioBackgroundImage } : {}),
    ...(celebrityId ? { celebrityId } : {}),
    ...(aiSceneDensityMaxSec ? { aiSceneDensityMaxSec } : {}),
    ...(useReferenceImage ? { useReferenceImage: true } : {}),
    ...(showAudioBar ? { showAudioBar: true } : {}),
    ...(audioBarFile ? { audioBarFile } : {}),
    ...(showChannelAvatar ? { showChannelAvatar: true } : {}),
    ...((parseMascotCandidateCountFromStyleKey(thumbnailStyleKey) ?? input.mascotThumbnailCandidates)
      ? {
          mascotThumbnailCandidates:
            parseMascotCandidateCountFromStyleKey(thumbnailStyleKey) ?? input.mascotThumbnailCandidates,
        }
      : {}),
    ...(showSubscribe ? { showSubscribe: true } : {}),
    ...(showSmallVideo ? { showSmallVideo: true } : {}),
    ...(smallVideoFile ? { smallVideoFile } : {}),
    ...(subscribeFile ? { subscribeFile } : {}),
    ...(showDisclaimer ? { showDisclaimer: true } : {}),
    ...(disclaimerText ? { disclaimerText } : {}),
    ...(descriptionDisclaimerText ? { descriptionDisclaimerText } : {}),
  };
}

function assertEmailAvailableForChannel(email: string, channelId?: string): void {
  if (isDefaultLinkedEmail(email)) return;

  const normalized = email.toLowerCase();

  if (mailAccountsService.isYoutubeDeleted(normalized)) {
    throw new AppError(
      'Email đã xóa kênh YouTube, không thể tạo lại',
      400,
      'EMAIL_YT_DELETED',
    );
  }

  const taken = youtubeChannelsRepository
    .findAll()
    .some((c) => c.id !== channelId && c.linkedEmail.toLowerCase() === normalized);
  if (taken) {
    throw new AppError('Email already linked to another channel', 400, 'DUPLICATE_EMAIL');
  }
}

function isDefaultLinkedEmail(email: string): boolean {
  return email.toLowerCase() === 'default';
}

/** Stable-sort: Default-linked channels first, preserve relative order of the rest. */
function prioritizeDefaultChannels(channels: YoutubeChannel[]): YoutubeChannel[] {
  const defaults: YoutubeChannel[] = [];
  const others: YoutubeChannel[] = [];
  for (const channel of channels) {
    if (isDefaultLinkedEmail(channel.linkedEmail)) {
      defaults.push(channel);
    } else {
      others.push(channel);
    }
  }
  return [...defaults, ...others];
}

export class YoutubeChannelsService {
  getStats(): YoutubeChannelStats {
    const channels = youtubeChannelsRepository.findAll();
    const now = Date.now();

    return {
      total: channels.length,
      monetized: channels.filter((c) => c.monetizationStatus === 'monetized').length,
      inReview: channels.filter((c) => c.monetizationStatus === 'in_review').length,
      limited: channels.filter(
        (c) => c.monetizationStatus === 'limited' || c.monetizationStatus === 'demonetized',
      ).length,
      stale: channels.filter(isStale).length,
      addedThisWeek: channels.filter(
        (c) => now - new Date(c.createdAt).getTime() <= WEEK_MS,
      ).length,
    };
  }

  listPaginated(
    type: YoutubeChannelType | undefined,
    monetization: MonetizationStatus | undefined,
    query: string | undefined,
    page: number,
    limit: number,
  ) {
    const filtered = filterChannels(youtubeChannelsRepository.findAll(), type, monetization, query);
    const ordered = prioritizeDefaultChannels(filtered);
    const result = paginate(ordered, page, limit);
    return {
      ...result,
      items: result.items.map((channel) => ({
        ...channel,
        sourceNames: resolveSourceNamesForChannel(channel),
        sourceChannelNames: resolveSourceChannelNamesOnly(channel),
        backgroundFootageNames: resolveBackgroundFootageNamesOnly(channel),
        nextUploadAt: getNextYoutubePublishSlot(channel)?.iso ?? null,
      })),
    };
  }

  getById(id: string): YoutubeChannel {
    const channel = youtubeChannelsRepository.findById(id);
    if (!channel) {
      throw new AppError('Channel not found', 404, 'NOT_FOUND');
    }
    return {
      ...channel,
      language: normalizeChannelLanguage(channel.language),
      sourceNames: resolveSourceNamesForChannel(channel),
      sourceChannelNames: resolveSourceChannelNamesOnly(channel),
      backgroundFootageNames: resolveBackgroundFootageNamesOnly(channel),
      nextUploadAt: getNextYoutubePublishSlot(channel)?.iso ?? null,
    };
  }

  deleteChannel(id: string): void {
    const channel = this.getById(id);

    if (channel.status === 'deleted') {
      throw new AppError('Channel already deleted', 400, 'ALREADY_DELETED');
    }

    if (!isDefaultLinkedEmail(channel.linkedEmail)) {
      mailAccountsService.markYoutubeDeleted(channel.linkedEmail);
    }

    const removed = youtubeChannelsRepository.remove(id);
    if (!removed) {
      throw new AppError('Channel not found', 404, 'NOT_FOUND');
    }
  }

  pauseChannel(id: string): YoutubeChannel {
    const channel = this.getById(id);

    if (channel.status === 'deleted') {
      throw new AppError('Channel is deleted', 400, 'CHANNEL_DELETED');
    }

    if (channel.status === 'paused') {
      return channel;
    }

    const updated = youtubeChannelsRepository.update(id, (current) => ({
      ...current,
      status: 'paused',
    }));
    if (!updated) {
      throw new AppError('Channel not found', 404, 'NOT_FOUND');
    }

    return this.getById(id);
  }

  updateStats(id: string, input: { watchHours?: number; subscribers?: number }): YoutubeChannel {
    this.getById(id);
    const updated = youtubeChannelsRepository.update(id, (current) => ({
      ...current,
      ...(input.watchHours !== undefined ? { watchHours: input.watchHours } : {}),
      ...(input.subscribers !== undefined ? { subscribers: input.subscribers } : {}),
      statsUpdatedAt: new Date().toISOString(),
    }));
    if (!updated) {
      throw new AppError('Channel not found', 404, 'NOT_FOUND');
    }
    return this.getById(id);
  }

  /** Public subscriber count via yt-dlp. Watch hours are Studio-only and cannot be fetched. */
  async refreshSubscribers(id: string): Promise<YoutubeChannel> {
    const channel = this.getById(id);
    if (!channel.youtubeUrl || channel.youtubeUrl.includes('@channel_')) {
      throw new AppError('Channel has no YouTube URL', 400, 'NO_YOUTUBE_URL');
    }
    let subscriberCount: number | undefined;
    try {
      subscriberCount = (await fetchYoutubeChannelMetadata(channel.youtubeUrl)).subscriberCount;
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unknown error';
      throw new AppError(`Failed to fetch YouTube channel metadata: ${detail}`, 502, 'YOUTUBE_FETCH_FAILED');
    }
    if (subscriberCount === undefined) {
      throw new AppError('Subscriber count is hidden or unavailable', 422, 'SUBSCRIBERS_UNAVAILABLE');
    }
    return this.updateStats(id, { subscribers: subscriberCount });
  }

  resumeChannel(id: string): YoutubeChannel {
    const channel = this.getById(id);

    if (channel.status === 'deleted') {
      throw new AppError('Channel is deleted', 400, 'CHANNEL_DELETED');
    }

    if (channel.status !== 'paused') {
      throw new AppError('Channel is not paused', 400, 'CHANNEL_NOT_PAUSED');
    }

    const updated = youtubeChannelsRepository.update(id, (current) => ({
      ...current,
      status: 'active',
    }));
    if (!updated) {
      throw new AppError('Channel not found', 404, 'NOT_FOUND');
    }

    return this.getById(id);
  }

  async getLiveById(id: string): Promise<YoutubeChannel> {
    const channel = this.getById(id);
    try {
      return await this.refreshChannelMetadata(id, channel);
    } catch (err) {
      if (err instanceof AppError) throw err;
      const detail = err instanceof Error ? err.message : 'Unknown error';
      throw new AppError(
        `Failed to fetch YouTube channel metadata: ${detail}`,
        502,
        'YOUTUBE_FETCH_FAILED',
      );
    }
  }

  private async refreshChannelMetadata(id: string, channel = this.getById(id)): Promise<YoutubeChannel> {
    if (!channel.youtubeUrl || channel.youtubeUrl.includes('@channel_')) {
      return {
        ...channel,
        language: normalizeChannelLanguage(channel.language),
        nextUploadAt: getNextYoutubePublishSlot(channel)?.iso ?? null,
      };
    }
    const metadata = await fetchYoutubeChannelMetadata(channel.youtubeUrl);
    const handle = metadata.handle.startsWith('@') ? metadata.handle : `@${metadata.handle}`;

    const updated = youtubeChannelsRepository.update(id, (current) => ({
      ...current,
      name: metadata.name,
      handle,
      channelId: metadata.channelId ?? current.channelId,
      ...(metadata.subscriberCount !== undefined
        ? { subscribers: metadata.subscriberCount, statsUpdatedAt: new Date().toISOString() }
        : {}),
      // Keep the previous avatar when this sync did not return one.
      ...(metadata.avatarUrl ? { avatarUrl: metadata.avatarUrl } : {}),
    }));

    if (!updated) {
      throw new AppError('Channel not found', 404, 'NOT_FOUND');
    }

    return {
      ...updated,
      language: normalizeChannelLanguage(updated.language),
      nextUploadAt: getNextYoutubePublishSlot(updated)?.iso ?? null,
    };
  }

  private async fetchVideos(channel: YoutubeChannel): Promise<YoutubeChannelVideo[]> {
    if (!channel.youtubeUrl || channel.youtubeUrl.includes('@channel_')) {
      return [];
    }
    try {
      return await fetchAllYoutubeChannelVideos(channel.youtubeUrl);
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unknown error';
      throw new AppError(`Failed to fetch YouTube channel videos: ${detail}`, 502, 'YOUTUBE_FETCH_FAILED');
    }
  }

  private persistVideos(channelId: string, videos: YoutubeChannelVideo[]): string {
    const fetchedAt = new Date().toISOString();
    youtubeChannelVideosRepository.write(channelId, { channelId, fetchedAt, videos });
    return fetchedAt;
  }

  private mergeVideosWithPrepare(
    channelId: string,
    videos: YoutubeChannelVideo[],
    remoteKnown = false,
  ): YoutubeChannelVideo[] {
    const prepare = videoPrepareRepository.read(channelId);
    const uploadedFromFolder = listUploadedFolderVideos(channelId);
    return mergeChannelVideos(videos, prepare, uploadedFromFolder, { remoteKnown }).map(video =>
      isMissingTitleOrThumbnail(channelId, video) ? { ...video, missingTitleOrThumbnail: true } : video,
    );
  }

  async getVideos(id: string): Promise<{ items: YoutubeChannelVideo[]; fetchedAt?: string }> {
    const channel = this.getById(id);

    const store = youtubeChannelVideosRepository.read(id);
    if (store) {
      return {
        items: this.mergeVideosWithPrepare(id, store.videos, true),
        fetchedAt: store.fetchedAt,
      };
    }

    let videos: YoutubeChannelVideo[];
    try {
      videos = await this.fetchVideos(channel);
    } catch {
      return { items: this.mergeVideosWithPrepare(id, []) };
    }

    const fetchedAt = this.persistVideos(id, videos);
    return { items: this.mergeVideosWithPrepare(id, videos, true), fetchedAt };
  }

  /**
   * Source videos linked to the channel that are not yet in video-prepare.json: `Preparing` when the
   * remake skill already wrote a usable script for them (listed first), `Pending` otherwise.
   */
  getPendingSourceVideos(id: string): { items: YoutubeChannelVideo[] } {
    const scripted = new Set(listReadyScripts(id).map(item => item.sourceVideoId));
    const items = this.listUnpreparedSourceVideos(id).map(video =>
      scripted.has(video.id) ? { ...video, status: 'Preparing' as const } : video,
    );
    const rank = (video: YoutubeChannelVideo) => (video.status === 'Preparing' ? 0 : 1);
    // Stable sort: the source order stays within each group.
    return { items: items.sort((a, b) => rank(a) - rank(b)) };
  }

  private listUnpreparedSourceVideos(id: string): YoutubeChannelVideo[] {
    const channel = this.getById(id);
    const preparedIds = videoPrepareRepository.getPreparedVideoIds(id);
    if (channel.sourceMode === 'trend_brain') {
      const claimed = trendVideoIdsClaimedByOthers(id);
      return listTrendSourceVideos({ clusters: channel.trendClusters })
        .filter(video => !preparedIds.has(video.id) && !claimed.has(video.id))
        .map(video => ({
          id: video.id,
          title: video.title,
          url: video.url,
          viewCount: video.viewCount,
          duration: video.duration,
          status: 'Pending' as const,
        }));
    }
    const sources = resolveSourceChannelsByIds(channel.sourceChannels ?? []);

    const items: YoutubeChannelVideo[] = [];
    const seen = new Set<string>();

    for (const source of sources) {
      for (const video of sourceCatalogAdapter.listVideos(source.id)) {
        if (!video.url || preparedIds.has(video.id) || seen.has(video.id)) continue;
        seen.add(video.id);
        items.push({
          id: video.id,
          title: video.title,
          url: video.url,
          viewCount: video.viewCount,
          duration: video.duration,
          status: 'Pending',
        });
      }
    }

    return items;
  }

  deleteVideos(id: string, videoIds: string[]): { deleted: string[] } {
    this.getById(id);

    const requested = [...new Set(videoIds.map(videoId => videoId.trim()).filter(Boolean))];
    if (requested.length === 0) {
      throw new AppError('No video IDs provided', 400, 'VALIDATION_ERROR');
    }

    const prepareIds = videoPrepareRepository.getPreparedVideoIds(id);
    const deletable = requested.filter(videoId => prepareIds.has(videoId));
    if (deletable.length === 0) {
      throw new AppError(
        'No deletable videos found (Published videos cannot be deleted)',
        400,
        'NO_DELETABLE_VIDEOS',
      );
    }

    for (const videoId of deletable) {
      const folder = resolveYoutubeChannelVideoDir(id, videoId);
      if (folder) {
        fs.rmSync(folder, { recursive: true, force: true });
      }
    }

    const deleted = videoPrepareRepository.removeByVideoIds(id, deletable);
    return { deleted };
  }

  async moveVideos(
    sourceChannelId: string,
    targetChannelId: string,
    videoIds: string[],
  ): Promise<{ moved: string[] }> {
    this.getById(sourceChannelId);
    this.getById(targetChannelId);

    const normalizedTarget = targetChannelId.trim();
    if (sourceChannelId.trim() === normalizedTarget) {
      throw new AppError('Cannot move videos to the same channel', 400, 'SAME_CHANNEL');
    }

    const requested = [...new Set(videoIds.map(videoId => videoId.trim()).filter(Boolean))];
    if (requested.length === 0) {
      throw new AppError('No video IDs provided', 400, 'VALIDATION_ERROR');
    }

    const requestedSet = new Set(requested);
    const movableStatuses = new Set(['Prepared', 'Created']);
    const movableItems: VideoPrepareItem[] = videoPrepareRepository
      .read(sourceChannelId)
      .filter(item => {
        const videoId = item.videoId.trim();
        return videoId && requestedSet.has(videoId) && movableStatuses.has(item.status);
      });

    if (movableItems.length === 0) {
      throw new AppError(
        'No movable videos found (only Prepared and Created can be moved)',
        400,
        'NO_MOVABLE_VIDEOS',
      );
    }

    const targetPrepareIds = videoPrepareRepository.getPreparedVideoIds(normalizedTarget);
    for (const item of movableItems) {
      const videoId = item.videoId.trim();
      if (targetPrepareIds.has(videoId)) {
        throw new AppError(
          `Video «${videoId}» already exists on the target channel`,
          409,
          'VIDEO_ALREADY_EXISTS',
        );
      }
      const destDir = youtubeChannelVideoDir(normalizedTarget, videoId);
      if (fs.existsSync(destDir)) {
        throw new AppError(
          `Video folder «${videoId}» already exists on the target channel`,
          409,
          'VIDEO_ALREADY_EXISTS',
        );
      }
    }

    const movedIds: string[] = [];
    for (const item of movableItems) {
      const videoId = item.videoId.trim();
      try {
        await moveYoutubeChannelVideoBetweenChannels(sourceChannelId, normalizedTarget, videoId);
      } catch (err) {
        const detail = errorMessage(err);
        throw new AppError(`Failed to move video folder: ${detail}`, 500, 'MOVE_FOLDER_FAILED');
      }
      movedIds.push(videoId);
    }

    videoPrepareRepository.removeByVideoIds(sourceChannelId, movedIds);
    videoPrepareRepository.appendItems(
      normalizedTarget,
      movableItems.map(item => ({
        ...item,
        videoId: item.videoId.trim(),
      })),
    );

    return { moved: movedIds };
  }

  deleteAllUploadedVideoFolders(options?: {
    deletePreparedVideos?: boolean;
  }): { channelsProcessed: number; deletedFolders: number; deletedPreparedVideos: number } {
    const channels = youtubeChannelsRepository.findAll();
    let deletedFolders = 0;
    let deletedPreparedVideos = 0;
    const deletePreparedVideos = options?.deletePreparedVideos === true;

    for (const channel of channels) {
      const uploadsDir = youtubeChannelUploadsDir(channel.id);
      if (fs.existsSync(uploadsDir)) {
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(uploadsDir, { withFileTypes: true });
        } catch {
          entries = [];
        }

        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          fs.rmSync(path.join(uploadsDir, entry.name), { recursive: true, force: true });
          deletedFolders += 1;
        }
      }

      if (!deletePreparedVideos) continue;

      const nonUploadedIds = videoPrepareRepository
        .read(channel.id)
        .filter(item => item.status !== 'Uploaded')
        .map(item => item.videoId.trim())
        .filter(Boolean);

      if (nonUploadedIds.length === 0) continue;

      for (const videoId of nonUploadedIds) {
        const folder = resolveYoutubeChannelVideoDir(channel.id, videoId);
        if (folder) {
          fs.rmSync(folder, { recursive: true, force: true });
        }
      }

      deletedPreparedVideos += videoPrepareRepository.removeByVideoIds(channel.id, nonUploadedIds).length;
    }

    return {
      channelsProcessed: channels.length,
      deletedFolders,
      deletedPreparedVideos,
    };
  }

  async syncVideos(
    id: string,
  ): Promise<{ item: YoutubeChannel; videos: YoutubeChannelVideo[]; fetchedAt: string; source: 'youtube_api' | 'ytdlp' }> {
    const channel = this.getById(id);
    const viaApi = await this.syncViaDataApi(id);
    if (viaApi) {
      const fetchedAt = this.persistVideos(id, viaApi.videos);
      return { item: viaApi.item, videos: this.mergeVideosWithPrepare(id, viaApi.videos, true), fetchedAt, source: 'youtube_api' };
    }
    const [videos, item] = await Promise.all([
      this.fetchVideos(channel),
      this.refreshChannelMetadata(id, channel),
    ]);
    const fetchedAt = this.persistVideos(id, videos);
    return { item, videos: this.mergeVideosWithPrepare(id, videos, true), fetchedAt, source: 'ytdlp' };
  }

  /**
   * Channel with its own YouTube Data API key: channel totals + every upload (up to 500) with views,
   * likes, comments in a few quota units. null when there is no key or the API call fails, so the
   * caller falls back to yt-dlp.
   */
  private async syncViaDataApi(
    id: string,
  ): Promise<{ item: YoutubeChannel; videos: YoutubeChannelVideo[] } | null> {
    if (!youtubeApiKeyService.getApiKey(id)) return null;
    let metrics;
    try {
      metrics = await youtubeApiKeyService.getChannelMetrics(id, 500);
    } catch (err) {
      console.warn(`[youtube-channels] Data API sync failed for ${id}, falling back to yt-dlp:`, err instanceof Error ? err.message : err);
      return null;
    }
    const { channel: stats } = metrics;
    const handle = stats.handle ? (stats.handle.startsWith('@') ? stats.handle : `@${stats.handle}`) : undefined;
    const updated = youtubeChannelsRepository.update(id, (current) => ({
      ...current,
      ...(stats.title ? { name: stats.title } : {}),
      ...(handle ? { handle } : {}),
      channelId: stats.channelId,
      ...(stats.subscriberCount !== null ? { subscribers: stats.subscriberCount } : {}),
      statsUpdatedAt: metrics.fetchedAt,
      ...(stats.thumbnailUrl ? { avatarUrl: stats.thumbnailUrl } : {}),
    }));
    if (!updated) throw new AppError('Channel not found', 404, 'NOT_FOUND');

    const videos: YoutubeChannelVideo[] = metrics.videos.map((video) => ({
      id: video.id,
      title: video.title,
      url: `https://www.youtube.com/watch?v=${video.id}`,
      viewCount: video.viewCount,
      ...(video.likeCount !== null ? { likeCount: video.likeCount } : {}),
      ...(video.commentCount !== null ? { commentCount: video.commentCount } : {}),
      duration: video.durationSeconds,
      publishedAt: video.publishedAt,
    }));
    return {
      item: {
        ...updated,
        language: normalizeChannelLanguage(updated.language),
        nextUploadAt: getNextYoutubePublishSlot(updated)?.iso ?? null,
      },
      videos,
    };
  }

  async getVideoComments(
    channelId: string,
    videoId: string,
  ): Promise<{ items: YoutubeVideoComment[] }> {
    this.getById(channelId);

    try {
      const items = await fetchYoutubeVideoComments(videoId);
      return { items };
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unknown error';
      throw new AppError(
        `Failed to fetch YouTube video comments: ${detail}`,
        502,
        'YOUTUBE_FETCH_FAILED',
      );
    }
  }

  async create(input: CreateYoutubeChannelInput): Promise<YoutubeChannel> {
    const config = validateChannelConfig(input);
    assertEmailAvailableForChannel(config.linkedEmail);

    const niche = input.niche.trim();
    if (niche && !nichesService.exists(niche)) {
      throw new AppError('Niche not found', 400, 'INVALID_NICHE');
    }

    let name = '';
    let handle = '';
    let youtubeUrl = '';
    let channelId: string | undefined = undefined;

    if (input.channelUrl && input.channelUrl.trim() !== '') {
      const { platform, url, fullUrl } = parseYoutubeChannelUrl(input.channelUrl);
      if (platform !== 'youtube') {
        throw new AppError('Channel URL must be a YouTube link', 400, 'INVALID_PLATFORM');
      }

      const canonicalUrl = canonicalizeSourceUrl(fullUrl);

      const exists = youtubeChannelsRepository
        .findAll()
        .some((c) => canonicalizeSourceUrl(c.youtubeUrl) === canonicalUrl);
      if (exists) {
        throw new AppError('YouTube channel already exists', 400, 'DUPLICATE_CHANNEL');
      }

      // Temporarily skip YouTube metadata fetch on create; sync from channel detail instead.
      // try {
      //   const metadata = await fetchYoutubeChannelMetadata(fullUrl);
      //
      //   const duplicateById = youtubeChannelsRepository
      //     .findAll()
      //     .some((c) => c.channelId && c.channelId === metadata.channelId);
      //   if (duplicateById) {
      //     throw new AppError('YouTube channel already exists', 400, 'DUPLICATE_CHANNEL');
      //   }
      //
      //   handle = metadata.handle.startsWith('@') ? metadata.handle : `@${metadata.handle}`;
      //   youtubeUrl = `https://youtube.com/${handle}`;
      //   name = metadata.name;
      //   channelId = metadata.channelId;
      // } catch (err) {
      //   if (err instanceof AppError) throw err;
      //   const detail = err instanceof Error ? err.message : 'Unknown error';
      //   throw new AppError(
      //     `Failed to fetch YouTube channel metadata: ${detail}`,
      //     502,
      //     'YOUTUBE_FETCH_FAILED',
      //   );
      // }

      youtubeUrl = fullUrl;
      if (url.startsWith('@')) {
        handle = url;
      } else {
        handle = `@channel_${generateId().slice(0, 8)}`;
      }
      name = buildMinimalName(url, platform);
      channelId = undefined;
    } else {
      const id = generateId().slice(0, 8);
      handle = `@channel_${id}`;
      youtubeUrl = `https://youtube.com/${handle}`;
      
      name = defaultChannelName(config.linkedEmail);
    }

    const hasChannelUrl = Boolean(input.channelUrl?.trim());

    const channel: YoutubeChannel = {
      id: generateId(),
      name,
      handle,
      youtubeUrl,
      channelId,
      type: input.type,
      niche,
      language: input.language,
      monetizationStatus: 'in_review',
      healthScore: 'medium',
      status: hasChannelUrl ? 'created' : 'init',
      linkedEmail: config.linkedEmail,
      uploadSchedule: config.uploadSchedule,
      sourceChannels: config.sourceChannels,
      ...(config.sourceMode === 'trend_brain' ? { sourceMode: 'trend_brain' as const } : {}),
      ...(config.trendClusters ? { trendClusters: config.trendClusters } : {}),
      ...(config.remakeAuto ? { remakeAuto: config.remakeAuto } : {}),
      contentProjectId: buildProjectId(handle),
      createdAt: new Date().toISOString(),
      uploadFrequency: input.uploadFrequency,
      ...(config.videoCreationOrder ? { videoCreationOrder: config.videoCreationOrder } : {}),
      ...(config.backgroundFootageSources?.length
        ? { backgroundFootageSources: config.backgroundFootageSources }
        : {}),
      ...(config.thumbnailStyleKey ? { thumbnailStyleKey: config.thumbnailStyleKey } : {}),
      ...(config.captionStyleKey ? { captionStyleKey: config.captionStyleKey } : {}),
      ...(config.reupAudioVideoType ? { reupAudioVideoType: config.reupAudioVideoType } : {}),
      ...(config.reupAudioVisualStyleId
        ? { reupAudioVisualStyleId: config.reupAudioVisualStyleId }
        : {}),
      ...(config.reupAudioBackgroundImage
        ? { reupAudioBackgroundImage: config.reupAudioBackgroundImage }
        : {}),
      ...(config.celebrityId ? { celebrityId: config.celebrityId } : {}),
      ...(config.aiSceneDensityMaxSec ? { aiSceneDensityMaxSec: config.aiSceneDensityMaxSec } : {}),
      ...(config.useReferenceImage ? { useReferenceImage: true } : {}),
      ...(config.showAudioBar ? { showAudioBar: true } : {}),
      ...(config.audioBarFile ? { audioBarFile: config.audioBarFile } : {}),
      ...(config.showChannelAvatar ? { showChannelAvatar: true } : {}),
      ...((parseMascotCandidateCountFromStyleKey(config.thumbnailStyleKey) ?? config.mascotThumbnailCandidates)
        ? {
            mascotThumbnailCandidates:
              parseMascotCandidateCountFromStyleKey(config.thumbnailStyleKey) ?? config.mascotThumbnailCandidates,
          }
        : {}),
      ...(config.showSubscribe ? { showSubscribe: true } : {}),
      ...(config.showSmallVideo ? { showSmallVideo: true } : {}),
      ...(config.smallVideoFile ? { smallVideoFile: config.smallVideoFile } : {}),
      ...(config.subscribeFile ? { subscribeFile: config.subscribeFile } : {}),
      ...(config.showDisclaimer ? { showDisclaimer: true } : {}),
      ...(config.disclaimerText ? { disclaimerText: config.disclaimerText } : {}),
      ...(config.descriptionDisclaimerText
        ? { descriptionDisclaimerText: config.descriptionDisclaimerText }
        : {}),
    };

    if (input.thumbnailBackgroundTempSessionId?.trim()) {
      thumbnailBackgroundsService.moveTempToChannel(
        input.thumbnailBackgroundTempSessionId.trim(),
        channel.id,
      );
    }
    if (input.avatarTempSessionId?.trim()) {
      channelAvatarsService.moveTempToChannel(input.avatarTempSessionId.trim(), channel.id);
    }
    if (input.mascotTempSessionId?.trim()) {
      channelMascotImagesService.moveTempToChannel(input.mascotTempSessionId.trim(), channel.id);
    }

    const selectedBackground = input.thumbnailBackgroundFile?.trim();
    if (selectedBackground) {
      channel.thumbnailBackgroundFile = thumbnailBackgroundsService.assertChannelFile(
        channel.id,
        selectedBackground,
      );
    }

    return youtubeChannelsRepository.prepend(channel);
  }

  async update(id: string, input: UpdateYoutubeChannelInput): Promise<YoutubeChannel> {
    const current = this.getById(id);
    const config = validateChannelConfig(input);
    // Only a newly chosen email is checked: keeping the channel's own email always saves.
    if (config.linkedEmail.toLowerCase() !== current.linkedEmail.toLowerCase()) {
      assertEmailAvailableForChannel(config.linkedEmail, id);
    }

    const niche = input.niche.trim();
    if (niche && !nichesService.exists(niche)) {
      throw new AppError('Niche not found', 400, 'INVALID_NICHE');
    }

    const channelUrl = input.channelUrl?.trim() ?? '';
    // Temporarily allow channel URL updates for all linked emails (was locked to default only).
    // if (channelUrl && !isDefaultLinkedEmail(current.linkedEmail)) {
    //   throw new AppError(
    //     'Channel URL can only be updated when linked email is default',
    //     400,
    //     'CHANNEL_URL_LOCKED',
    //   );
    // }

    let identityUpdate: { handle: string; youtubeUrl: string } | undefined;
    let channelUrlChanged = false;

    if (channelUrl) {
      const { platform, url, fullUrl } = parseYoutubeChannelUrl(channelUrl);
      if (platform !== 'youtube') {
        throw new AppError('Channel URL must be a YouTube link', 400, 'INVALID_PLATFORM');
      }

      const canonicalUrl = canonicalizeSourceUrl(fullUrl);
      const exists = youtubeChannelsRepository
        .findAll()
        .some((c) => c.id !== id && canonicalizeSourceUrl(c.youtubeUrl) === canonicalUrl);
      if (exists) {
        throw new AppError('YouTube channel already exists', 400, 'DUPLICATE_CHANNEL');
      }

      // Temporarily skip YouTube metadata fetch on URL update; sync from channel detail instead.
      // try {
      //   const metadata = await fetchYoutubeChannelMetadata(fullUrl);
      //   const duplicateById = youtubeChannelsRepository
      //     .findAll()
      //     .some((c) => c.id !== id && c.channelId && c.channelId === metadata.channelId);
      //   if (duplicateById) {
      //     throw new AppError('YouTube channel already exists', 400, 'DUPLICATE_CHANNEL');
      //   }
      //
      //   const handle = metadata.handle.startsWith('@') ? metadata.handle : `@${metadata.handle}`;
      //   identityUpdate = {
      //     name: metadata.name,
      //     handle,
      //     youtubeUrl: `https://youtube.com/${handle}`,
      //     channelId: metadata.channelId,
      //   };
      // } catch (err) {
      //   if (err instanceof AppError) throw err;
      //   const detail = err instanceof Error ? err.message : 'Unknown error';
      //   throw new AppError(
      //     `Failed to fetch YouTube channel metadata: ${detail}`,
      //     502,
      //     'YOUTUBE_FETCH_FAILED',
      //   );
      // }

      identityUpdate = {
        handle: url.startsWith('@') ? url : current.handle,
        youtubeUrl: fullUrl,
      };
      channelUrlChanged = canonicalUrl !== canonicalizeSourceUrl(current.youtubeUrl);
    } else if (input.channelUrl !== undefined) {
      // URL explicitly cleared: back to a placeholder channel, unless it already is one.
      const isPlaceholder =
        current.handle.startsWith('@channel_') &&
        current.youtubeUrl === `https://youtube.com/${current.handle}`;
      if (!isPlaceholder) {
        const handle = `@channel_${generateId().slice(0, 8)}`;
        identityUpdate = { handle, youtubeUrl: `https://youtube.com/${handle}` };
        channelUrlChanged = true;
      }
    }

    const updated = youtubeChannelsRepository.update(id, (existing) => {
      const next: YoutubeChannel = {
        ...existing,
        type: input.type,
        language: input.language,
        niche,
        linkedEmail: config.linkedEmail,
        sourceChannels: config.sourceChannels,
        uploadSchedule: config.uploadSchedule,
        uploadFrequency: input.uploadFrequency,
      };

      if (identityUpdate) {
        next.handle = identityUpdate.handle;
        next.youtubeUrl = identityUpdate.youtubeUrl;
        delete next.channelId;
        if (channelUrlChanged) {
          // Pointing at a different channel: reset to a brand-new channel (same defaults as create without URL).
          next.status = 'init';
          next.name = defaultChannelName(config.linkedEmail);
          delete next.lastUploadAt;
          delete next.avatarUrl;
          delete next.subscribers;
          delete next.watchHours;
          delete next.statsUpdatedAt;
        } else if (existing.status === 'init') {
          next.status = 'created';
        }
      }

      if (config.videoCreationOrder) {
        next.videoCreationOrder = config.videoCreationOrder;
      } else {
        delete next.videoCreationOrder;
      }

      if (config.sourceMode === 'trend_brain') next.sourceMode = 'trend_brain';
      else delete next.sourceMode;
      if (config.trendClusters) next.trendClusters = config.trendClusters;
      else delete next.trendClusters;
      if (config.remakeAuto) next.remakeAuto = config.remakeAuto;
      else delete next.remakeAuto;

      delete (next as { backgroundFootageMode?: unknown }).backgroundFootageMode;
      if (config.backgroundFootageSources?.length) {
        next.backgroundFootageSources = config.backgroundFootageSources;
      } else {
        delete next.backgroundFootageSources;
      }

      if (config.thumbnailStyleKey) {
        next.thumbnailStyleKey = config.thumbnailStyleKey;
      } else {
        delete next.thumbnailStyleKey;
      }

      const selectedBackground = input.thumbnailBackgroundFile?.trim();
      if (selectedBackground) {
        next.thumbnailBackgroundFile = thumbnailBackgroundsService.assertChannelFile(
          id,
          selectedBackground,
        );
      } else {
        delete next.thumbnailBackgroundFile;
      }

      if (config.showDisclaimer) {
        next.showDisclaimer = true;
      } else {
        delete next.showDisclaimer;
      }
      if (config.showChannelAvatar) {
        next.showChannelAvatar = true;
      } else {
        delete next.showChannelAvatar;
      }
      const mascotCandidates = parseMascotCandidateCountFromStyleKey(next.thumbnailStyleKey);
      if (mascotCandidates) {
        next.mascotThumbnailCandidates = mascotCandidates;
      } else if (config.mascotThumbnailCandidates && !next.thumbnailStyleKey) {
        next.mascotThumbnailCandidates = config.mascotThumbnailCandidates;
      } else {
        delete next.mascotThumbnailCandidates;
      }
      if (config.showSubscribe) {
        next.showSubscribe = true;
      } else {
        delete next.showSubscribe;
      }
      if (config.disclaimerText) {
        next.disclaimerText = config.disclaimerText;
      } else {
        delete next.disclaimerText;
      }
      if (config.descriptionDisclaimerText) {
        next.descriptionDisclaimerText = config.descriptionDisclaimerText;
      } else {
        delete next.descriptionDisclaimerText;
      }

      if (isReupAudioChannelType(input.type)) {
        next.reupAudioVideoType = config.reupAudioVideoType;
        if (config.reupAudioVisualStyleId) {
          next.reupAudioVisualStyleId = config.reupAudioVisualStyleId;
        } else {
          delete next.reupAudioVisualStyleId;
        }
        if (config.reupAudioBackgroundImage) {
          next.reupAudioBackgroundImage = config.reupAudioBackgroundImage;
        } else {
          delete next.reupAudioBackgroundImage;
        }
        if (config.celebrityId) {
          next.celebrityId = config.celebrityId;
        } else {
          delete next.celebrityId;
        }
        if (config.aiSceneDensityMaxSec) {
          next.aiSceneDensityMaxSec = config.aiSceneDensityMaxSec;
        } else {
          delete next.aiSceneDensityMaxSec;
        }
        if (config.useReferenceImage) {
          next.useReferenceImage = true;
        } else {
          delete next.useReferenceImage;
        }
        if (config.reupAudioVideoType === 'si' && config.showAudioBar) {
          next.showAudioBar = true;
        } else {
          delete next.showAudioBar;
        }
        if (config.reupAudioVideoType === 'si' && config.audioBarFile) {
          next.audioBarFile = config.audioBarFile;
        } else {
          delete next.audioBarFile;
        }
        if (
          (config.reupAudioVideoType === 'si' || isAiSceneVideoType(config.reupAudioVideoType)) &&
          config.showSmallVideo
        ) {
          next.showSmallVideo = true;
        } else {
          delete next.showSmallVideo;
        }
        if (
          (config.reupAudioVideoType === 'si' || isAiSceneVideoType(config.reupAudioVideoType)) &&
          config.smallVideoFile
        ) {
          next.smallVideoFile = config.smallVideoFile;
        } else {
          delete next.smallVideoFile;
        }
        if (config.reupAudioVideoType === 'si' && config.subscribeFile) {
          next.subscribeFile = config.subscribeFile;
        } else {
          delete next.subscribeFile;
        }
        if (config.captionStyleKey) {
          next.captionStyleKey = config.captionStyleKey;
        } else {
          delete next.captionStyleKey;
        }
      } else {
        delete next.reupAudioVideoType;
        delete next.reupAudioVisualStyleId;
        delete next.reupAudioBackgroundImage;
        delete next.celebrityId;
        delete next.aiSceneDensityMaxSec;
        delete next.useReferenceImage;
        delete next.showAudioBar;
        delete next.audioBarFile;
        delete next.showSmallVideo;
        delete next.smallVideoFile;
        delete next.subscribeFile;
        delete next.captionStyleKey;
      }

      if (!isReupChannelType(input.type)) {
        delete next.reupVideoSourceId;
        delete next.reupAudioSourceId;
      }

      return next;
    });

    if (!updated) {
      throw new AppError('Channel not found', 404, 'NOT_FOUND');
    }

    if (channelUrlChanged) {
      this.resetChannelVideos(id);
    }

    return updated;
  }

  /** Drops fetched/prepared/uploaded video data so the channel starts clean. */
  private resetChannelVideos(id: string): void {
    youtubeChannelVideosRepository.delete(id);

    for (const item of videoPrepareRepository.read(id)) {
      const videoId = item.videoId.trim();
      if (!videoId) continue;
      const folder = resolveYoutubeChannelVideoDir(id, videoId);
      if (folder) fs.rmSync(folder, { recursive: true, force: true });
    }
    const prepareIds = [...videoPrepareRepository.getPreparedVideoIds(id)];
    videoPrepareRepository.removeByVideoIds(id, prepareIds);

    fs.rmSync(youtubeChannelUploadsDir(id), { recursive: true, force: true });
  }

  async createVideos(id: string) {
    return videoProductionService.createVideosForYoutubeChannel(id);
  }

  async createVideosForAllReupChannels() {
    return videoProductionService.createVideosForAllReupChannels();
  }

  async createVideosForChannels(channelIds: string[]) {
    return videoProductionService.createVideosForChannels(channelIds);
  }
}

export const youtubeChannelsService = new YoutubeChannelsService();
