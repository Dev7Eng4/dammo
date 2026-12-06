import fs from 'node:fs/promises';
import path from 'node:path';
import { clusterVisualPlan, MASCOT_ROLE_MAX_SHARE, type MascotRole } from '../../../brains/psy-clusters.js';
import { youtubeChannelsRepository } from '../../../youtube-channels/youtube-channels.repository.js';
import { CHANNEL_MASCOT_CHARACTER_ID, resolveChannelMascotImagePath } from './ai-video-channel-mascots.js';
import { IMAGE_REFERENCES_DIRNAME } from './ai-video.constants.js';
import type { MascotProfile } from './ai-video-mascot-profile.js';
import type { AiVideoCharacterReference } from './ai-video.types.js';

/**
 * What the channel mascot does in a channel's videos, from the channel's cluster (psy-clusters.ts
 * CLUSTER_VISUAL_PLANS). `lead` (the old behaviour, and the default outside the clusters): every scene is
 * written around the mascot. `host` / `rare`: scenes follow a human cast (reference flow) and the mascot is
 * one listed character the scene writer may use for the opening, chapter starts, explanations and the closing.
 */
export function resolveChannelMascotRole(channelId: string | undefined): MascotRole {
  return clusterVisualPlan(resolveChannelNiche(channelId))?.mascotRole ?? 'lead';
}

/** The channel's niche id (ja-psy-k1…), or undefined. */
export function resolveChannelNiche(channelId: string | undefined): string | undefined {
  const id = channelId?.trim();
  return id ? youtubeChannelsRepository.findById(id)?.niche : undefined;
}

function roleRule(role: Exclude<MascotRole, 'lead'>, channelNiche: string | undefined): string {
  const plan = clusterVisualPlan(channelNiche);
  const maxShare = `at most about 1 scene in ${Math.round(1 / MASCOT_ROLE_MAX_SHARE[role])}`;
  if (role === 'rare') {
    return `ROLE: the channel mascot, NOT a person in the story. Put this id in references only for the very first scene and the closing scene of the video (${maxShare}); every other scene shows the human characters, places or objects.`;
  }
  return (
    'ROLE: the channel host and narrator, NOT a person in the story. Put this id in references only for: the opening of the video, the start of a chapter, ' +
    `a study or an abstract idea explained by acting out a simple visual metaphor, and the closing (${maxShare}). ` +
    'Never let it play the story\'s named people or stand in a scene with them as one of them; story moments show the human characters. ' +
    (plan?.mascot ? `Channel note: ${plan.mascot}` : '')
  ).trim();
}

/** The mascot as a character of the reference flow's cast (its image is the channel mascot, copied by placeHostMascotImage). */
export function hostMascotCharacter(
  profile: MascotProfile,
  role: Exclude<MascotRole, 'lead'>,
  channelNiche: string | undefined,
): AiVideoCharacterReference {
  return {
    id: CHANNEL_MASCOT_CHARACTER_ID,
    name: 'Channel host (mascot)',
    description: `Base identity to write in prompts, word for word: "${profile.identityPhrase}". ${roleRule(role, channelNiche)}`,
    prompt: profile.identityPhrase,
  };
}

/** Adds the mascot to a designed cast (replacing any character the LLM itself called "mascot"), mascot first. */
export function withHostMascotCharacter(
  characters: AiVideoCharacterReference[],
  mascot: AiVideoCharacterReference,
): AiVideoCharacterReference[] {
  return [mascot, ...characters.filter(character => character.id !== CHANNEL_MASCOT_CHARACTER_ID)];
}

/**
 * Copies the channel mascot image into the video's image-references as `mascot.<ext>`, so the character image
 * step skips it (it is never redrawn) and the Characters tab shows it. Returns false when the channel has none.
 */
export async function placeHostMascotImage(channelId: string | undefined, workDir: string): Promise<boolean> {
  const source = await resolveChannelMascotImagePath(channelId);
  if (!source) return false;
  const dir = path.join(workDir, IMAGE_REFERENCES_DIRNAME);
  await fs.mkdir(dir, { recursive: true });
  const existing = (await fs.readdir(dir)).find(name => path.parse(name).name === CHANNEL_MASCOT_CHARACTER_ID);
  if (existing) await fs.rm(path.join(dir, existing), { force: true });
  await fs.copyFile(source, path.join(dir, `${CHANNEL_MASCOT_CHARACTER_ID}${path.extname(source).toLowerCase()}`));
  return true;
}

/**
 * Host / rare channels: share of image scenes that list the mascot. Null when it is within the role's limit
 * (or there are too few scenes to judge), else a message.
 */
export function findHostMascotShareIssue(
  scenes: Array<{ type?: string; references?: string[] }>,
  role: Exclude<MascotRole, 'lead'>,
): string | null {
  const images = scenes.filter(scene => scene.type !== 'title');
  if (images.length < 8) return null;
  const withMascot = images.filter(scene => scene.references?.includes(CHANNEL_MASCOT_CHARACTER_ID)).length;
  const max = MASCOT_ROLE_MAX_SHARE[role];
  if (withMascot / images.length > max) {
    return `mascot in ${withMascot}/${images.length} scenes (${role}: at most ${Math.round(max * 100)}%) — story scenes should show the human cast`;
  }
  return null;
}
