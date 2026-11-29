import path from 'node:path';
import { AI_SLIDES_DIRNAME, AI_VIDEOS_DIRNAME } from './ai-video.constants.js';

/** File basename of a scene (0-based index → `scene-001`), shared by its image and its clip. */
export function sceneFileBaseName(index: number): string {
  return `scene-${String(index + 1).padStart(3, '0')}`;
}

/** Scene image path relative to the work dir (`images/scene-001.jpg`), as stored in a scene's `path`. */
export function sceneImageRelativePath(index: number): string {
  return path.posix.join(AI_SLIDES_DIRNAME, `${sceneFileBaseName(index)}.jpg`);
}

/** Scene clip path relative to the work dir (`videos/scene-001.mp4`), as stored in a scene's `videoPath`. */
export function sceneClipRelativePath(index: number): string {
  return path.posix.join(AI_VIDEOS_DIRNAME, `${sceneFileBaseName(index)}.mp4`);
}
