import { Hono } from 'hono';
import { mediaBrowserProviderSchema } from '../llm-browser/llm-browser.schema.js';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { isAppError } from '../../shared/http/errors.js';
import { z } from 'zod';
import { channelVideoMotionService } from './channel-video-motion.service.js';
import { channelVideoRemakeService } from './channel-video-remake.service.js';
import { startPreparingFromReadyScript } from './preparing-video.service.js';
import { videoProductionUiService } from './video-production-ui.service.js';
import { splitLongScenes } from './scene-split.service.js';

const remakeSchema = z.object({
  provider: z.enum(['gpt', 'gemini', 'claude']).optional(),
  promptSetId: z.string().optional(),
  notes: z.string().max(4000).optional(),
});
const scriptSchema = z.object({ text: z.string().min(1).max(200_000) });
const motionSchema = z.object({
  mode: z.enum(['intro', 'full', 'interleaved', 'scenes']),
  indexes: z.array(z.number().int().min(0)).max(500).optional(),
  provider: mediaBrowserProviderSchema.optional(),
});
const voiceSchema = z.object({
  speaker: z.number().int().min(0),
  speedScale: z.number().min(0.5).max(2),
  /** Saved VOICEVOX voice: its speaker and prosody win, speedScale multiplies its speed. */
  presetId: z.string().min(1).optional(),
});

function streamFileAsset(
  request: Request,
  asset: { filePath: string; contentType: string; size: number },
): Response {
  const range = request.headers.get('range');
  const commonHeaders = {
    'Accept-Ranges': 'bytes',
    'Content-Type': asset.contentType,
    'Cache-Control': 'private, no-cache',
  };

  if (!range) {
    const body = Readable.toWeb(fs.createReadStream(asset.filePath));
    return new Response(body as ReadableStream, {
      status: 200,
      headers: { ...commonHeaders, 'Content-Length': String(asset.size) },
    });
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  const start = match?.[1] ? Number(match[1]) : 0;
  const requestedEnd = match?.[2] ? Number(match[2]) : asset.size - 1;
  const end = Math.min(requestedEnd, asset.size - 1);

  if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end) {
    return new Response(null, {
      status: 416,
      headers: { ...commonHeaders, 'Content-Range': `bytes */${asset.size}` },
    });
  }

  const body = Readable.toWeb(fs.createReadStream(asset.filePath, { start, end }));
  return new Response(body as ReadableStream, {
    status: 206,
    headers: {
      ...commonHeaders,
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${asset.size}`,
    },
  });
}

export function createVideoProductionUiRoutes() {
  const app = new Hono();

  app.get('/videos', (c) => {
    const basePath = c.req.path;
    return c.json({ items: videoProductionUiService.listVideos(basePath) });
  });

  /** Opens a skill script that has no folder yet (Preparing): creates the video folder so the tabs work. */
  app.post('/videos/:channelId/:videoId/start-preparing', async (c) =>
    c.json(await startPreparingFromReadyScript(c.req.param('channelId'), c.req.param('videoId'))),
  );

  app.get('/videos/:channelId/:videoId/video', (c) => {
    const asset = videoProductionUiService.getOutputVideo(
      c.req.param('channelId'),
      c.req.param('videoId'),
    );
    return streamFileAsset(c.req.raw, asset);
  });

  app.get('/videos/:channelId/:videoId/thumbnail', (c) => {
    const asset = videoProductionUiService.getThumbnail(
      c.req.param('channelId'),
      c.req.param('videoId'),
    );
    return streamFileAsset(c.req.raw, asset);
  });

  app.get('/videos/:channelId/:videoId/metadata', (c) => {
    const videoBasePath = c.req.path.replace(/\/metadata$/, '');
    const result = videoProductionUiService.getMetadata(
      c.req.param('channelId'),
      c.req.param('videoId'),
      videoBasePath,
    );
    return c.json(result);
  });

  app.get('/videos/:channelId/:videoId/scenes', (c) => {
    const channelId = c.req.param('channelId');
    const videoId = c.req.param('videoId');
    const basePath = c.req.path;
    const result = videoProductionUiService.getScenes(channelId, videoId, basePath);
    return c.json(result);
  });

  app.get('/videos/:channelId/:videoId/scenes/:sceneIndex/image', (c) => {
    const sceneIndex = Number(c.req.param('sceneIndex'));
    const asset = videoProductionUiService.getSceneImage(
      c.req.param('channelId'),
      c.req.param('videoId'),
      sceneIndex,
    );
    return streamFileAsset(c.req.raw, asset);
  });

  app.put('/videos/:channelId/:videoId/scenes/:sceneIndex/image', async (c) => {
    const sceneIndex = Number(c.req.param('sceneIndex'));
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      return c.json({ error: 'File is required' }, 400);
    }
    const result = await videoProductionUiService.replaceSceneImage(
      c.req.param('channelId'),
      c.req.param('videoId'),
      sceneIndex,
      file,
      c.req.path,
    );
    return c.json(result);
  });

  app.patch('/videos/:channelId/:videoId/scenes/:sceneIndex', async (c) => {
    const sceneIndex = Number(c.req.param('sceneIndex'));
    const body = (await c.req.json().catch(() => ({}))) as {
      prompt?: unknown;
      references?: unknown;
    };
    const result = videoProductionUiService.updateScene(
      c.req.param('channelId'),
      c.req.param('videoId'),
      sceneIndex,
      body,
      c.req.path,
    );
    return c.json(result);
  });

  app.post('/videos/:channelId/:videoId/scenes/:sceneIndex/regenerate', async (c) => {
    const sceneIndex = Number(c.req.param('sceneIndex'));
    const result = await videoProductionUiService.regenerateSceneImage(
      c.req.param('channelId'),
      c.req.param('videoId'),
      sceneIndex,
      c.req.path,
    );
    return c.json(result);
  });

  app.post('/videos/:channelId/:videoId/scenes/regenerate-missing', async (c) => {
    const result = await videoProductionUiService.regenerateMissingSceneImages(
      c.req.param('channelId'),
      c.req.param('videoId'),
      c.req.path,
    );
    return c.json(result);
  });

  /** Split only the scenes longer than maxSec; the new parts come back without an image. */
  app.post('/videos/:channelId/:videoId/scenes/split-long', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { maxSec?: unknown };
    const channelId = c.req.param('channelId');
    const videoId = c.req.param('videoId');
    const split = await splitLongScenes(channelId, videoId, Number(body.maxSec));
    const scenes = videoProductionUiService.getScenes(channelId, videoId, c.req.path.replace(/\/split-long$/, ''));
    return c.json({ ...scenes, split });
  });

  /** Ảnh → video: scene images turned into Flow clips. */
  app.get('/videos/:channelId/:videoId/motion', (c) =>
    c.json(channelVideoMotionService.state(c.req.param('channelId'), c.req.param('videoId'))),
  );

  app.post('/videos/:channelId/:videoId/motion', async (c) => {
    const body = motionSchema.parse(await c.req.json());
    return c.json(
      channelVideoMotionService.generate(c.req.param('channelId'), c.req.param('videoId'), body.mode, body.indexes, body.provider),
      202,
    );
  });

  app.delete('/videos/:channelId/:videoId/motion/:sceneIndex', async (c) =>
    c.json(
      await channelVideoMotionService.removeClip(
        c.req.param('channelId'),
        c.req.param('videoId'),
        Number(c.req.param('sceneIndex')),
      ),
    ),
  );

  app.put('/videos/:channelId/:videoId/motion/:sceneIndex/clip', async (c) => {
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      return c.json({ error: 'File is required' }, 400);
    }
    return c.json(
      await channelVideoMotionService.replaceClip(
        c.req.param('channelId'),
        c.req.param('videoId'),
        Number(c.req.param('sceneIndex')),
        file,
      ),
    );
  });

  app.get('/videos/:channelId/:videoId/scenes/:sceneIndex/clip', (c) => {
    const filePath = channelVideoMotionService.clipFile(
      c.req.param('channelId'),
      c.req.param('videoId'),
      Number(c.req.param('sceneIndex')),
    );
    return streamFileAsset(c.req.raw, { filePath, contentType: 'video/mp4', size: fs.statSync(filePath).size });
  });

  app.get('/videos/:channelId/:videoId/audio', (c) => {
    const filePath = channelVideoRemakeService.audioFile(c.req.param('channelId'), c.req.param('videoId'));
    return streamFileAsset(c.req.raw, { filePath, contentType: 'audio/mpeg', size: fs.statSync(filePath).size });
  });

  app.get('/videos/:channelId/:videoId/script', (c) =>
    c.json(channelVideoRemakeService.getScript(c.req.param('channelId'), c.req.param('videoId'))),
  );

  app.put('/videos/:channelId/:videoId/script', async (c) => {
    const { text } = scriptSchema.parse(await c.req.json());
    return c.json(await channelVideoRemakeService.saveScript(c.req.param('channelId'), c.req.param('videoId'), text));
  });

  app.post('/videos/:channelId/:videoId/script/remake', async (c) => {
    const body = remakeSchema.parse(await c.req.json().catch(() => ({})));
    return c.json(await channelVideoRemakeService.startRemake(c.req.param('channelId'), c.req.param('videoId'), body), 202);
  });

  app.post('/videos/:channelId/:videoId/script/import-remake', async (c) => {
    const { jobId } = z.object({ jobId: z.string().optional() }).parse(await c.req.json().catch(() => ({})));
    return c.json(await channelVideoRemakeService.importRemake(c.req.param('channelId'), c.req.param('videoId'), jobId));
  });

  app.post('/videos/:channelId/:videoId/voice', async (c) => {
    const body = voiceSchema.parse(await c.req.json());
    return c.json(channelVideoRemakeService.startVoice(c.req.param('channelId'), c.req.param('videoId'), body), 202);
  });

  app.get('/videos/:channelId/:videoId/transcript', (c) => {
    const result = videoProductionUiService.getTranscript(
      c.req.param('channelId'),
      c.req.param('videoId'),
    );
    return c.json(result);
  });

  app.get('/videos/:channelId/:videoId/characters', (c) => {
    const channelId = c.req.param('channelId');
    const videoId = c.req.param('videoId');
    const basePath = c.req.path;
    const result = videoProductionUiService.getCharacters(channelId, videoId, basePath);
    return c.json(result);
  });

  app.post('/videos/:channelId/:videoId/characters', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown;
      description?: unknown;
      prompt?: unknown;
    } | null;
    const result = videoProductionUiService.addCharacter(
      c.req.param('channelId'),
      c.req.param('videoId'),
      {
        name: typeof body?.name === 'string' ? body.name : '',
        description: typeof body?.description === 'string' ? body.description : undefined,
        prompt: typeof body?.prompt === 'string' ? body.prompt : undefined,
      },
      c.req.path,
    );
    return c.json(result, 201);
  });

  app.post('/videos/:channelId/:videoId/characters/generate-missing', async (c) => {
    const result = await videoProductionUiService.generateMissingCharacterImages(
      c.req.param('channelId'),
      c.req.param('videoId'),
      c.req.path.replace(/\/generate-missing$/, ''),
    );
    return c.json(result);
  });

  app.post('/videos/:channelId/:videoId/characters/:characterId/image', async (c) => {
    const form = await c.req.parseBody();
    const image = form['image'];
    if (!(image instanceof File) || image.size === 0) {
      return c.json({ error: 'Image file is required', code: 'IMAGE_REQUIRED' }, 400);
    }
    if (image.size > 10 * 1024 * 1024) {
      return c.json({ error: 'Image is too large (max 10 MB)', code: 'IMAGE_TOO_LARGE' }, 413);
    }
    // Strip the trailing "/<characterId>/image" to get the characters collection path.
    const collectionPath = c.req.path.replace(/\/[^/]+\/image$/, '');
    const result = videoProductionUiService.setCharacterImage(
      c.req.param('channelId'),
      c.req.param('videoId'),
      c.req.param('characterId'),
      { buffer: Buffer.from(await image.arrayBuffer()), contentType: image.type },
      collectionPath,
    );
    return c.json(result);
  });

  app.get('/videos/:channelId/:videoId/characters/:characterId/image', (c) => {
    const asset = videoProductionUiService.getCharacterImage(
      c.req.param('channelId'),
      c.req.param('videoId'),
      c.req.param('characterId'),
    );
    return streamFileAsset(c.req.raw, asset);
  });

  app.onError((err, c) => {
    if (isAppError(err)) {
      return c.json({ error: err.message, code: err.code }, err.statusCode as 400);
    }
    if (err instanceof z.ZodError) {
      return c.json({ error: err.issues.map((issue) => issue.message).join('; '), code: 'VALIDATION_ERROR' }, 400);
    }
    return c.json({ error: 'Internal server error' }, 500);
  });

  return app;
}
