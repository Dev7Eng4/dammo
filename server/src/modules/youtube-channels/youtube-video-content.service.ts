import { errorMessage } from '../../shared/error-message.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  resolveYoutubeChannelUploadedVideoDir,
  resolveYoutubeChannelVideoDir,
} from '../../config/paths.js';
import { runFfmpeg } from '../../infrastructure/ffmpeg/ffmpeg-runner.js';
import { readJson, writeJson } from '../../infrastructure/storage/json-store.js';
import { AppError } from '../../shared/http/errors.js';
import { parseVideoMetaContent } from '../video-production/shared/meta/metadata.types.js';
import {
  findOldThumbnailPath,
  findThumbnailPath,
} from '../youtube-upload/upload-assets.js';
import { findFinalVideoMp4 } from '../video-production/shared/render-core/video-output-file.js';
import { videoPrepareRepository } from './video-prepare.repository.js';
import { appSettingsService } from '../app-settings/app-settings.service.js';
import { generateThumbnailWithoutWatermark } from '../video-production/shared/thumbnail/remove-gemini-watermark.js';
import {
  readMascotThumbnailCandidatesFile,
  resolveThumbnailCandidatesDir,
  writeMascotThumbnailCandidatesFile,
} from '../video-production/shared/thumbnail/run-mascot-thumbnail.js';
import { youtubeChannelsRepository } from './youtube-channels.repository.js';

const VIDEO_META_FILENAME = 'video-meta.json';
const THUMBNAIL_FILENAME = 'thumbnail.jpg';

export interface YoutubeVideoContent {
  title: string;
  description: string;
  tags: string[];
  hasThumbnail: boolean;
  /** Modified time of the thumbnail file; appended to its URL so a replaced image is refetched. */
  thumbnailVersion?: number | null;
  hasOldThumbnail: boolean;
  videoFolderPath: string;
  hasVideo: boolean;
  /** mtime of the final mp4, so a re-rendered video gets a new URL. */
  videoVersion?: number | null;
  /** image_generation_prompt from video-meta.json (null when the video has none). */
  thumbnailPrompt: string | null;
}

export interface UpdateYoutubeVideoContentInput {
  title: string;
  description: string;
  tags: string[];
}

export interface YoutubeThumbnailUpload {
  buffer: Buffer;
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
}

export type YoutubeVideoAssetKind = 'thumbnail' | 'old-thumbnail' | 'video';

export interface YoutubeVideoAsset {
  filePath: string;
  contentType: string;
  size: number;
}

function assertSafeId(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.includes('..') || normalized.includes('/') || normalized.includes('\\')) {
    throw new AppError(`Invalid ${label}`, 400, 'INVALID_ID');
  }
  return normalized;
}

function requireViewableVideoFolder(channelId: string, videoId: string): string {
  const safeChannelId = assertSafeId(channelId, 'channel id');
  const safeVideoId = assertSafeId(videoId, 'video id');

  if (!youtubeChannelsRepository.findById(safeChannelId)) {
    throw new AppError('Channel not found', 404, 'NOT_FOUND');
  }

  const prepareItem = videoPrepareRepository
    .read(safeChannelId)
    .find(item =>
      item.videoId.trim() === safeVideoId &&
      (item.status === 'Prepared' || item.status === 'Created'),
    );

  if (prepareItem) {
    const folderPath = resolveYoutubeChannelVideoDir(safeChannelId, safeVideoId);
    if (folderPath) return folderPath;
  }

  const uploadedFolderPath = resolveYoutubeChannelUploadedVideoDir(safeChannelId, safeVideoId);
  if (uploadedFolderPath) return uploadedFolderPath;

  if (!prepareItem) {
    throw new AppError(
      'Video is not in Prepared or Created status',
      409,
      'VIDEO_NOT_VIEWABLE',
    );
  }

  throw new AppError('Video folder not found', 404, 'VIDEO_FOLDER_NOT_FOUND');
}

function metadataPath(folderPath: string): string {
  return path.join(folderPath, VIDEO_META_FILENAME);
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeTags(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return [...new Set(values.map(tag => normalizeText(tag).trim()).filter(Boolean))];
}

function readRawMetadata(folderPath: string): Record<string, unknown> {
  const filePath = metadataPath(folderPath);
  const raw = readJson<unknown>(filePath);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('video-meta.json not found or invalid', 404, 'VIDEO_METADATA_NOT_FOUND');
  }
  return raw as Record<string, unknown>;
}

function getWritableMetadata(raw: Record<string, unknown>): Record<string, unknown> {
  const result = raw.result;
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const resultRecord = result as Record<string, unknown>;
    const metadata = resultRecord.metadata;
    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
      return metadata as Record<string, unknown>;
    }
  }

  const metadata = raw.metadata;
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    return metadata as Record<string, unknown>;
  }

  throw new AppError('video-meta.json is missing metadata', 422, 'INVALID_VIDEO_METADATA');
}

function imageContentType(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      return 'image/jpeg';
  }
}

function thumbnailUploadExtension(contentType: YoutubeThumbnailUpload['contentType']): string {
  if (contentType === 'image/png') return '.png';
  if (contentType === 'image/webp') return '.webp';
  return '.jpg';
}

async function stageThumbnailJpeg(
  folderPath: string,
  upload: YoutubeThumbnailUpload,
): Promise<string> {
  const token = randomUUID();
  const inputPath = path.join(
    folderPath,
    `.thumbnail-upload-${token}${thumbnailUploadExtension(upload.contentType)}`,
  );
  const outputPath = path.join(folderPath, `.thumbnail-upload-${token}.converted.jpg`);

  await fs.promises.writeFile(inputPath, upload.buffer);
  try {
    await runFfmpeg(
      ['-y', '-i', inputPath, '-frames:v', '1', '-q:v', '2', outputPath],
      { label: 'thumbnail-upload', encoderFallback: false },
    );
    const stat = await fs.promises.stat(outputPath);
    if (!stat.isFile() || stat.size === 0) {
      throw new AppError('Converted thumbnail is empty', 422, 'INVALID_THUMBNAIL_IMAGE');
    }
    return outputPath;
  } catch (error) {
    await fs.promises.rm(outputPath, { force: true }).catch(() => undefined);
    if (error instanceof AppError) throw error;
    const detail = error instanceof Error ? error.message : 'Invalid image';
    throw new AppError(
      `Could not convert thumbnail image: ${detail}`,
      422,
      'INVALID_THUMBNAIL_IMAGE',
    );
  } finally {
    await fs.promises.rm(inputPath, { force: true }).catch(() => undefined);
  }
}

/**
 * findThumbnailPath() accepts any `thumbnail.<ext>` and picks the alphabetically first, so a stale
 * `thumbnail.jpeg`/`.gif`/... would keep winning over the freshly saved `thumbnail.jpg`.
 */
async function removeStaleThumbnails(folderPath: string): Promise<void> {
  for (const file of fs.readdirSync(folderPath)) {
    const ext = path.extname(file);
    if (!ext || file === THUMBNAIL_FILENAME) continue;
    if (path.basename(file, ext).toLowerCase() !== 'thumbnail') continue;
    await fs.promises.rm(path.join(folderPath, file), { force: true }).catch(() => undefined);
  }
}

export async function replaceThumbnailJpeg(folderPath: string, stagedPath: string): Promise<void> {
  const targetPath = path.join(folderPath, THUMBNAIL_FILENAME);
  const backupPath = path.join(folderPath, `.thumbnail-backup-${randomUUID()}.jpg`);
  const hadTarget = fs.existsSync(targetPath);

  if (hadTarget) {
    await fs.promises.rename(targetPath, backupPath);
  }

  try {
    await fs.promises.rename(stagedPath, targetPath);
    if (hadTarget) {
      await fs.promises.rm(backupPath, { force: true }).catch(() => undefined);
    }
    await removeStaleThumbnails(folderPath);
  } catch (error) {
    if (hadTarget && !fs.existsSync(targetPath)) {
      await fs.promises.rename(backupPath, targetPath).catch(() => undefined);
    }
    throw error;
  }
}

const watermarkRemovalsInFlight = new Set<string>();

const THUMBNAIL_CANDIDATE_FILE_PATTERN = /^candidate-\d+\.jpg$/;

export interface ThumbnailCandidateItem {
  file: string | null;
  angle: string;
  hookLines: string[];
  emphasis: string;
  error: string | null;
  selected: boolean;
  /** Picked by the pipeline (judge winner). */
  aiPicked: boolean;
  /** Judge verdict; null when the candidate was not judged. */
  judgement: {
    score: number;
    textCorrect: boolean;
    textIssues: string;
    mascotMatch: number;
    readability: number;
    curiosity: number;
    titleFit: number;
    reason: string;
  } | null;
}

export interface ThumbnailCandidatesResult {
  items: ThumbnailCandidateItem[];
  judgeError: string | null;
}

function assertCandidateFileName(file: string): string {
  if (!THUMBNAIL_CANDIDATE_FILE_PATTERN.test(file)) {
    throw new AppError('Invalid thumbnail candidate', 400, 'INVALID_THUMBNAIL_CANDIDATE');
  }
  return file;
}

export class YoutubeVideoContentService {
  get(channelId: string, videoId: string): YoutubeVideoContent {
    const folderPath = requireViewableVideoFolder(channelId, videoId);
    const raw = readRawMetadata(folderPath);
    const thumbnailPath = findThumbnailPath(folderPath);
    const oldThumbnailPath = findOldThumbnailPath(folderPath);
    const videoPath = findFinalVideoMp4(folderPath);
    let parsed;
    try {
      parsed = parseVideoMetaContent(raw);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Invalid metadata';
      throw new AppError(detail, 422, 'INVALID_VIDEO_METADATA');
    }

    return {
      title: normalizeText(parsed.metadata.title),
      description: normalizeText(parsed.metadata.description),
      tags: normalizeTags(parsed.metadata.tags),
      hasThumbnail: Boolean(thumbnailPath),
      thumbnailVersion: thumbnailPath ? Math.round(fs.statSync(thumbnailPath).mtimeMs) : null,
      hasOldThumbnail: Boolean(oldThumbnailPath),
      videoFolderPath: path.resolve(folderPath),
      hasVideo: Boolean(videoPath),
      videoVersion: videoPath ? Math.round(fs.statSync(videoPath).mtimeMs) : null,
      thumbnailPrompt: normalizeText(parsed.image_generation_prompt) || null,
    };
  }

  async update(
    channelId: string,
    videoId: string,
    input: UpdateYoutubeVideoContentInput,
    thumbnail?: YoutubeThumbnailUpload,
  ): Promise<YoutubeVideoContent> {
    const folderPath = requireViewableVideoFolder(channelId, videoId);
    const raw = readRawMetadata(folderPath);
    let stagedThumbnailPath: string | null = null;

    try {
      parseVideoMetaContent(raw);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Invalid metadata';
      throw new AppError(detail, 422, 'INVALID_VIDEO_METADATA');
    }

    try {
      if (thumbnail) {
        stagedThumbnailPath = await stageThumbnailJpeg(folderPath, thumbnail);
      }

      const metadata = getWritableMetadata(raw);
      const tags = normalizeTags(input.tags);
      metadata.title = input.title.trim();
      metadata.description = input.description;
      metadata.tags = tags;
      writeJson(metadataPath(folderPath), raw);
      videoPrepareRepository.updateTitle(channelId, videoId, input.title);

      if (stagedThumbnailPath) {
        await replaceThumbnailJpeg(folderPath, stagedThumbnailPath);
        stagedThumbnailPath = null;
      }

      return this.get(channelId, videoId);
    } finally {
      if (stagedThumbnailPath) {
        await fs.promises.rm(stagedThumbnailPath, { force: true }).catch(() => undefined);
      }
    }
  }

  /**
   * Manual "remove watermark": regenerate the saved thumbnail through Meta with the prompt from Settings
   * (works whether or not the automatic toggle is on) and replace thumbnail.jpg with the result.
   */
  async removeThumbnailWatermark(channelId: string, videoId: string): Promise<YoutubeVideoContent> {
    const folderPath = requireViewableVideoFolder(channelId, videoId);
    const thumbnailPath = findThumbnailPath(folderPath);
    if (!thumbnailPath) {
      throw new AppError('Thumbnail not found', 404, 'THUMBNAIL_NOT_FOUND');
    }

    const key = path.resolve(folderPath);
    if (watermarkRemovalsInFlight.has(key)) {
      throw new AppError('Watermark removal is already running for this video', 409, 'WATERMARK_REMOVAL_IN_PROGRESS');
    }

    watermarkRemovalsInFlight.add(key);
    let generatedPath: string | null = null;
    try {
      const { removeGeminiWatermarkPrompt } = appSettingsService.get();
      try {
        generatedPath = await generateThumbnailWithoutWatermark(thumbnailPath, removeGeminiWatermarkPrompt);
      } catch (error) {
        if (error instanceof AppError) throw error;
        const detail = errorMessage(error);
        throw new AppError(`Watermark removal failed: ${detail}`, 502, 'WATERMARK_REMOVAL_FAILED');
      }

      await replaceThumbnailJpeg(folderPath, generatedPath);
      generatedPath = null;
      return this.get(channelId, videoId);
    } finally {
      watermarkRemovalsInFlight.delete(key);
      if (generatedPath) await fs.promises.rm(generatedPath, { force: true }).catch(() => undefined);
    }
  }

  /** Mascot thumbnail candidates of a video (empty when the video was not made with a mascot thumbnail). */
  async listThumbnailCandidates(channelId: string, videoId: string): Promise<ThumbnailCandidatesResult> {
    const folderPath = requireViewableVideoFolder(channelId, videoId);
    const file = await readMascotThumbnailCandidatesFile(folderPath);
    const items = (file?.candidates ?? []).map(candidate => ({
      file: candidate.file ?? null,
      angle: candidate.angle,
      hookLines: candidate.hookLines,
      emphasis: candidate.emphasis,
      error: candidate.error ?? null,
      selected: Boolean(candidate.file) && candidate.file === file?.selectedFile,
      aiPicked: Boolean(candidate.file) && candidate.file === file?.aiPickedFile,
      judgement: candidate.judgement ?? null,
    }));
    return { items, judgeError: file?.judgeError ?? null };
  }

  getThumbnailCandidateAsset(channelId: string, videoId: string, fileName: string): YoutubeVideoAsset {
    const folderPath = requireViewableVideoFolder(channelId, videoId);
    const filePath = path.join(resolveThumbnailCandidatesDir(folderPath), assertCandidateFileName(fileName));
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      throw new AppError('Thumbnail candidate not found', 404, 'THUMBNAIL_CANDIDATE_NOT_FOUND');
    }
    return { filePath, contentType: 'image/jpeg', size: fs.statSync(filePath).size };
  }

  /** Make a candidate the video thumbnail (copied over thumbnail.jpg). */
  async selectThumbnailCandidate(channelId: string, videoId: string, fileName: string): Promise<YoutubeVideoContent> {
    const folderPath = requireViewableVideoFolder(channelId, videoId);
    const candidateFile = await readMascotThumbnailCandidatesFile(folderPath);
    const safeName = assertCandidateFileName(fileName);
    if (!candidateFile?.candidates.some(candidate => candidate.file === safeName)) {
      throw new AppError('Thumbnail candidate not found', 404, 'THUMBNAIL_CANDIDATE_NOT_FOUND');
    }
    const asset = this.getThumbnailCandidateAsset(channelId, videoId, safeName);

    const stagedPath = path.join(folderPath, `.thumbnail-candidate-${randomUUID()}.jpg`);
    await fs.promises.copyFile(asset.filePath, stagedPath);
    try {
      await replaceThumbnailJpeg(folderPath, stagedPath);
    } catch (error) {
      await fs.promises.rm(stagedPath, { force: true }).catch(() => undefined);
      throw error;
    }
    await writeMascotThumbnailCandidatesFile(folderPath, { ...candidateFile, selectedFile: safeName });
    return this.get(channelId, videoId);
  }

  getAsset(channelId: string, videoId: string, kind: YoutubeVideoAssetKind): YoutubeVideoAsset {
    const folderPath = requireViewableVideoFolder(channelId, videoId);
    const filePath =
      kind === 'video'
        ? findFinalVideoMp4(folderPath)
        : kind === 'old-thumbnail'
          ? findOldThumbnailPath(folderPath)
          : findThumbnailPath(folderPath);

    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      throw new AppError(
        kind === 'video' ? 'Video file not found' : 'Thumbnail not found',
        404,
        kind === 'video' ? 'VIDEO_FILE_NOT_FOUND' : 'THUMBNAIL_NOT_FOUND',
      );
    }

    return {
      filePath,
      contentType: kind === 'video' ? 'video/mp4' : imageContentType(filePath),
      size: fs.statSync(filePath).size,
    };
  }
}

export const youtubeVideoContentService = new YoutubeVideoContentService();
