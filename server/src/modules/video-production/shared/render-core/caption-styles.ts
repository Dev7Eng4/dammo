import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../../../../config/paths.js';
import { AppError } from '../../../../shared/http/errors.js';

export const CAPTION_FONT_SIZE_WITH_BOX = 60;
export const CAPTION_FONT_SIZE_WITHOUT_BOX = 55;

/** `none` burns no captions into the video (and skips the transcript rewrite step). */
export const CAPTION_NONE_KEY = 'none';

export const CAPTION_STYLE_KEYS = [
  'none',
  'default',
  'noto_sans_red_white',
  'noto_sans_red_white_box',
  'noto_sans_blue_white',
  'noto_sans_blue_white_box',
  'noto_sans_yellow',
  'noto_sans_yellow_box',
  'noto_sans_cyan_white',
  'noto_sans_cyan_white_box',
  'noto_sans_white_purple',
  'noto_sans_white_purple_box',
  'bizudp_gothic',
  'bizudp_gothic_red_white',
  'bizudp_gothic_red_white_box',
  'bizudp_gothic_tight_box',
  'manga_vertical',
  'zen_kaku',
  'zen_kaku_blue_white',
  'zen_kaku_blue_white_box',
  'noto_serif',
  'serif_white_purple',
  'serif_white_purple_box',
  'serif_yellow',
  'serif_yellow_box',
  'serif_cyan_white',
  'serif_cyan_white_box',
  'serif_red_white',
  'serif_red_white_box',
] as const;

export type CaptionStyleKey = (typeof CAPTION_STYLE_KEYS)[number];

/**
 * `tight_box`: a half-see-through dark box hugs each caption line (ASS BorderStyle 3) under
 * white text with a thin dark outline. No full-width band is drawn.
 * `manga_vertical`: vertical text (縦書き) in a manga box: narration in a square box top-right,
 * a character's 「…」 line in a speech bubble (see manga-caption.ts).
 */
export type CaptionAssLayout = 'single' | 'glow_dual' | 'tight_box' | 'manga_vertical';

export interface CaptionStylePreset {
  key: CaptionStyleKey;
  label: string;
  fontRelPath: string;
  fontAssName: string;
  fontSize: number;
  primaryColor: string;
  /** ASS OutlineColour (&HAABBGGRR). Default black when omitted. */
  outlineColor?: string;
  showBackgroundBox: boolean;
  /** Distance from the frame bottom to the caption's bottom line (px). Overrides the default. */
  marginBottomPx?: number;
  outlinePx: number;
  shadowPx: number;
  /** ASS Spacing (extra px between characters). Defaults to SUBTITLE_CHAR_SPACING. */
  charSpacing?: number;
  assLayout?: CaptionAssLayout;
  glowPrimaryColor?: string;
  glowOutlineColor?: string;
  glowOutlinePx?: number;
  glowBlur?: number;
  /** tight_box: box colour (&HAABBGGRR) and the padding between text and box edge (px). */
  boxColor?: string;
  boxPaddingPx?: number;
  /** Font line height ÷ em (hhea ascent + descent). ASS sizes fonts by line height, manga layout needs the em. */
  fontLineHeightRatio?: number;
}

type CaptionStyleDualBaseId =
  | 'noto_sans_red_white'
  | 'noto_sans_blue_white'
  | 'noto_sans_yellow'
  | 'noto_sans_cyan_white'
  | 'noto_sans_white_purple'
  | 'bizudp_gothic_red_white'
  | 'zen_kaku_blue_white'
  | 'serif_white_purple'
  | 'serif_yellow'
  | 'serif_cyan_white'
  | 'serif_red_white';

type CaptionStyleBase = {
  id: CaptionStyleDualBaseId;
  label: string;
  fontRelPath: string;
  fontAssName: string;
  primaryColor: string;
  outlineColor?: string;
  outlinePx: number;
  shadowPx: number;
  charSpacing?: number;
  assLayout?: CaptionAssLayout;
  glowPrimaryColor?: string;
  glowOutlineColor?: string;
  glowOutlinePx?: number;
  glowBlur?: number;
};

function expandBoxPair(base: CaptionStyleBase): [CaptionStylePreset, CaptionStylePreset] {
  const { id, label, ...style } = base;
  return [
    {
      ...style,
      key: id,
      label,
      showBackgroundBox: false,
      fontSize: CAPTION_FONT_SIZE_WITHOUT_BOX,
    },
    {
      ...style,
      key: `${id}_box`,
      label: `${label} + Box`,
      showBackgroundBox: true,
      fontSize: CAPTION_FONT_SIZE_WITH_BOX,
    },
  ];
}

function presetsFromPairs(...bases: CaptionStyleBase[]): Record<string, CaptionStylePreset> {
  return Object.fromEntries(bases.flatMap(base => expandBoxPair(base).map(preset => [preset.key, preset])));
}

const CAPTION_STYLE_DUAL_BASES: CaptionStyleBase[] = [
  {
    id: 'noto_sans_red_white',
    label: 'Noto Sans Red text + White stroke',
    fontRelPath: 'fonts/NotoSansJP-Black.ttf',
    fontAssName: 'Noto Sans JP Black',
    primaryColor: '&H00250BB8',
    outlineColor: '&H00FFFFFF',
    outlinePx: 3.6,
    shadowPx: 1.5,
  },
  {
    id: 'noto_sans_blue_white',
    label: 'Noto Sans Blue text + White stroke',
    fontRelPath: 'fonts/NotoSansJP-Black.ttf',
    fontAssName: 'Noto Sans JP Black',
    primaryColor: '&H00F0A843',
    outlineColor: '&H00FFFFFF',
    outlinePx: 2.4,
    shadowPx: 1.5,
    charSpacing: 2,
  },
  {
    id: 'noto_sans_yellow',
    label: 'Noto Sans Yellow text',
    fontRelPath: 'fonts/NotoSansJP-Black.ttf',
    fontAssName: 'Noto Sans JP Black',
    primaryColor: '&H0000FFFF',
    outlinePx: 3.6,
    shadowPx: 1.5,
  },
  {
    id: 'noto_sans_cyan_white',
    label: 'Noto Sans Cyan text + White stroke',
    fontRelPath: 'fonts/NotoSansJP-Black.ttf',
    fontAssName: 'Noto Sans JP Black',
    primaryColor: '&H00FFFF00',
    outlineColor: '&H00FFFFFF',
    outlinePx: 3.6,
    shadowPx: 1.5,
  },
  {
    id: 'noto_sans_white_purple',
    label: 'Noto Sans White text + Purple stroke',
    fontRelPath: 'fonts/NotoSansJP-Black.ttf',
    fontAssName: 'Noto Sans JP Black',
    primaryColor: '&H00FFFFFF',
    outlineColor: '&H00F0435A',
    outlinePx: 4.0,
    shadowPx: 0.3,
    charSpacing: 4,
  },
  {
    id: 'bizudp_gothic_red_white',
    label: 'BIZ UDPGothic Red text + White stroke',
    fontRelPath: 'fonts/BIZUDPGothic-Regular.ttf',
    fontAssName: 'BIZ UDPGothic',
    primaryColor: '&H00250BB8',
    outlineColor: '&H00FFFFFF',
    outlinePx: 5.5,
    shadowPx: 0.3,
    charSpacing: 4,
  },
  {
    id: 'zen_kaku_blue_white',
    label: 'Zen Kaku Blue text + White stroke',
    fontRelPath: 'fonts/ZenKakuGothicNew-Regular.ttf',
    fontAssName: 'Zen Kaku Gothic New',
    primaryColor: '&H00F0A843',
    outlineColor: '&H00FFFFFF',
    outlinePx: 2.4,
    shadowPx: 1.5,
    charSpacing: 2,
  },
  {
    id: 'serif_white_purple',
    label: 'Noto Serif White text + Purple stroke',
    fontRelPath: 'fonts/NotoSerifJP-SemiBold.ttf',
    fontAssName: 'Noto Serif JP',
    primaryColor: '&H00FFFFFF',
    outlineColor: '&H00F0435A',
    outlinePx: 4.0,
    shadowPx: 0.3,
    charSpacing: 4,
  },
  {
    id: 'serif_yellow',
    label: 'Noto Serif Yellow text',
    fontRelPath: 'fonts/NotoSerifJP-SemiBold.ttf',
    fontAssName: 'Noto Serif JP',
    primaryColor: '&H0000FFFF',
    outlinePx: 4.0,
    shadowPx: 0.3,
    charSpacing: 4,
  },
  {
    id: 'serif_cyan_white',
    label: 'Noto Serif Cyan text + White stroke',
    fontRelPath: 'fonts/NotoSerifJP-SemiBold.ttf',
    fontAssName: 'Noto Serif JP',
    primaryColor: '&H00FFFF00',
    outlineColor: '&H00FFFFFF',
    outlinePx: 3.6,
    shadowPx: 1.5,
    charSpacing: 4,
  },
  {
    id: 'serif_red_white',
    label: 'Noto Serif Red text + White stroke',
    fontRelPath: 'fonts/NotoSerifJP-SemiBold.ttf',
    fontAssName: 'Noto Serif JP',
    primaryColor: '&H00250BB8',
    outlineColor: '&H00FFFFFF',
    outlinePx: 4.0,
    shadowPx: 0.3,
    charSpacing: 4,
  },
];

export const CAPTION_STYLE_PRESETS: Record<Exclude<CaptionStyleKey, typeof CAPTION_NONE_KEY>, CaptionStylePreset> = {
  default: {
    key: 'default',
    label: 'Default',
    fontRelPath: 'fonts/NotoSansJP-Black.ttf',
    fontAssName: 'Noto Sans JP Black',
    fontSize: CAPTION_FONT_SIZE_WITH_BOX,
    primaryColor: '&H00FFFFFF',
    showBackgroundBox: true,
    outlinePx: 5.5,
    shadowPx: 0.3,
  },
  bizudp_gothic: {
    key: 'bizudp_gothic',
    label: 'BIZ UDPGothic',
    fontRelPath: 'fonts/BIZUDPGothic-Regular.ttf',
    fontAssName: 'BIZ UDPGothic',
    fontSize: CAPTION_FONT_SIZE_WITH_BOX,
    primaryColor: '&H00FFFFFF',
    showBackgroundBox: true,
    outlinePx: 5.5,
    shadowPx: 0.3,
    charSpacing: 4,
  },
  zen_kaku: {
    key: 'zen_kaku',
    label: 'Zen Kaku',
    fontRelPath: 'fonts/ZenKakuGothicNew-Regular.ttf',
    fontAssName: 'Zen Kaku Gothic New',
    fontSize: CAPTION_FONT_SIZE_WITH_BOX,
    primaryColor: '&H00FFFFFF',
    showBackgroundBox: true,
    outlinePx: 5.5,
    shadowPx: 0.3,
  },
  bizudp_gothic_tight_box: {
    key: 'bizudp_gothic_tight_box',
    label: 'BIZ UDPGothic Bold + Tight box',
    fontRelPath: 'fonts/BIZUDPGothic-Bold.ttf',
    fontAssName: 'BIZ UDPGothic',
    // BIZ UDPGothic draws larger than Noto at the same size: 46 here ≈ Noto 60.
    fontSize: 46,
    primaryColor: '&H00FFFFFF',
    outlineColor: '&H00202020',
    showBackgroundBox: false,
    marginBottomPx: 96,
    outlinePx: 2,
    shadowPx: 1.5,
    charSpacing: 2,
    assLayout: 'tight_box',
    boxColor: '&H48000000',
    boxPaddingPx: 14,
  },
  manga_vertical: {
    key: 'manga_vertical',
    label: 'Manga vertical (narration box + speech bubble)',
    // Soft, medium-weight gothic: inside a white box the text needs no heavy stroke to stay readable.
    fontRelPath: 'fonts/ZenKakuGothicNew-Medium.ttf',
    fontAssName: 'Zen Kaku Gothic New Medium',
    fontSize: 87,
    fontLineHeightRatio: 1.448,
    primaryColor: '&H00101010',
    showBackgroundBox: false,
    outlinePx: 0,
    shadowPx: 0,
    assLayout: 'manga_vertical',
  },
  noto_serif: {
    key: 'noto_serif',
    label: 'Noto Serif',
    fontRelPath: 'fonts/NotoSerifJP-SemiBold.ttf',
    fontAssName: 'Noto Serif JP',
    fontSize: CAPTION_FONT_SIZE_WITHOUT_BOX,
    primaryColor: '&H00FFFFFF',
    showBackgroundBox: false,
    outlinePx: 4.0,
    shadowPx: 0.3,
    charSpacing: 4,
  },
  ...(presetsFromPairs(...CAPTION_STYLE_DUAL_BASES) as Record<CaptionStyleDualBaseId | `${CaptionStyleDualBaseId}_box`, CaptionStylePreset>),
};

export function shouldShowCaptionBackgroundBox(key?: string | null): boolean {
  return getCaptionStylePreset(key).showBackgroundBox;
}

export function isCaptionStyleKey(value: string): value is CaptionStyleKey {
  return (CAPTION_STYLE_KEYS as readonly string[]).includes(value);
}

export function resolveCaptionStyleKey(key?: string | null): CaptionStyleKey {
  const trimmed = key?.trim();
  if (!trimmed) return 'default';
  return isCaptionStyleKey(trimmed) ? trimmed : 'default';
}

export function assertValidCaptionStyleKey(key: string | undefined, required = false): CaptionStyleKey | undefined {
  const trimmed = key?.trim();
  if (!trimmed) {
    if (required) {
      throw new AppError('Caption style is required for Reup Audio channels', 400, 'VALIDATION_ERROR');
    }
    return undefined;
  }

  if (!isCaptionStyleKey(trimmed)) {
    throw new AppError(`Invalid caption style: ${trimmed}`, 400, 'VALIDATION_ERROR');
  }

  return trimmed;
}

export function isCaptionDisabled(key?: string | null): boolean {
  return resolveCaptionStyleKey(key) === CAPTION_NONE_KEY;
}

/** `none` has no preset of its own; it falls back to `default` so font asset checks still work. */
export function getCaptionStylePreset(key?: string | null): CaptionStylePreset {
  const resolved = resolveCaptionStyleKey(key);
  return CAPTION_STYLE_PRESETS[resolved === CAPTION_NONE_KEY ? 'default' : resolved];
}

export interface CaptionFontAssets {
  fontPath: string;
  fontDir: string;
}

export function resolveCaptionFont(captionStyleKey?: CaptionStyleKey | string | null): CaptionFontAssets {
  const preset = getCaptionStylePreset(captionStyleKey);
  const fontPath = path.join(paths.reupSiAssetsDir, preset.fontRelPath);

  if (!fs.existsSync(fontPath)) {
    throw new AppError(
      `Missing caption font for style "${preset.key}" in ${paths.reupSiAssetsDir}: ${preset.fontRelPath}`,
      500,
      'SI_ASSETS_MISSING',
    );
  }

  return {
    fontPath,
    fontDir: path.dirname(fontPath),
  };
}
