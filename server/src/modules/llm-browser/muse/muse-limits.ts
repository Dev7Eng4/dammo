import { AppError, isAppError } from '../../../shared/http/errors.js';

/**
 * Muse's own limits on an account, and how long a Chrome profile rests after hitting one.
 *
 * Besides its token plan (weekly share + top-up tokens), Muse caps how many videos one account makes in about
 * 24 hours (about 200, per World History Studio's notes) and refuses messages sent too fast. When it refuses, the
 * profile rests for that kind of media (image or video) until the time Muse names, or a default below; then one
 * job tries it again. The rest is stored on the profile (`museRest`) so it survives a restart and shows on the
 * Chrome profiles screen, where it can be cleared by hand.
 */

export const MUSE_LIMIT_CODE = 'MUSE_LIMIT_REACHED';

export type MuseLimitKind = 'daily' | 'rate' | 'tokens';

/** Muse refused because of a limit, not because the prompt or its service failed. */
const LIMIT_PATTERN =
  /\blimit\b|reached (?:your|the|my)|too many (?:requests|videos|images)|rate.?limit|slow down|quota|out of (?:tokens|credits)|no (?:more )?(?:tokens|credits)|run out of|used up|try again tomorrow|come back tomorrow|giới hạn|hết (?:lượt|token|hạn mức)|quá nhiều (?:yêu cầu|lượt)|thử lại vào ngày mai/i;

const DAILY_PATTERN =
  /daily|per day|a day\b|today|tomorrow|24\s*h|24[- ]hours?|hàng ngày|mỗi ngày|trong ngày|hôm nay|ngày mai|24 giờ|(?:video|image) (?:generation )?limit|generation limit|giới hạn (?:tạo )?(?:video|ảnh)/i;
const RATE_PATTERN =
  /too many requests|rate.?limit|slow down|quá nhiều (?:yêu cầu|lượt)|gửi quá nhanh|try again in (?:a )?(?:few )?(?:seconds?|moments?|minutes?)|thử lại sau (?:vài|ít) (?:giây|phút)/i;
const TOKENS_PATTERN =
  /weekly|this week|hàng tuần|tuần này|out of (?:tokens|credits)|no (?:more )?(?:tokens|credits)|tokens?\b|credits?\b|top.?up|hết token|upgrade|nâng cấp/i;

/** "in 3 hours", "after 2h 30m", "khoảng 45 phút", "in 1 hour and 10 minutes". */
const WAIT_PATTERN =
  /(?:\bin|after|wait|sau|trong|khoảng|chờ)\s+(?:about\s+|around\s+|khoảng\s+)?(?:(\d+(?:[.,]\d+)?)\s*(?:hours?|hrs?|h|giờ|tiếng)\b)?\s*(?:and\s+|và\s+)?(?:(\d+)\s*(?:minutes?|mins?|m|phút)\b)?/i;

/** Rest when Muse gives no time. */
const DEFAULT_REST_MS: Record<MuseLimitKind, number> = {
  daily: 3 * 60 * 60_000,
  rate: 10 * 60_000,
  tokens: 12 * 60 * 60_000,
};
/** A named wait is trusted within these bounds (plus a little slack). */
const MIN_REST_MS = 2 * 60_000;
const MAX_REST_MS = 7 * 24 * 60 * 60_000;
const REST_SLACK_MS = 2 * 60_000;

export interface MuseLimit {
  kind: MuseLimitKind;
  /** When the profile may try this media again (ms since epoch). */
  restUntil: number;
}

export function isMuseLimitText(text: string): boolean {
  return LIMIT_PATTERN.test(text);
}

/** The wait Muse names in its answer, in ms; undefined when it names none. */
export function parseMuseWaitMs(text: string): number | undefined {
  const match = WAIT_PATTERN.exec(text);
  if (!match || (!match[1] && !match[2])) return undefined;
  const hours = match[1] ? Number(match[1].replace(',', '.')) : 0;
  const minutes = match[2] ? Number(match[2]) : 0;
  const ms = (hours * 60 + minutes) * 60_000;
  return ms > 0 ? ms : undefined;
}

export function classifyMuseLimit(text: string, now = Date.now()): MuseLimit {
  const kind: MuseLimitKind = RATE_PATTERN.test(text) ? 'rate' : DAILY_PATTERN.test(text) ? 'daily' : TOKENS_PATTERN.test(text) ? 'tokens' : 'daily';
  const named = parseMuseWaitMs(text);
  const restMs = named !== undefined ? Math.min(MAX_REST_MS, Math.max(MIN_REST_MS, named + REST_SLACK_MS)) : DEFAULT_REST_MS[kind];
  return { kind, restUntil: now + restMs };
}

export function museLimitError(mediaKind: 'image' | 'video', detail: string, now = Date.now()): AppError {
  const limit = classifyMuseLimit(detail, now);
  return new AppError(`Muse ${mediaKind} limit reached on this account (${limit.kind}): ${detail}`, 429, MUSE_LIMIT_CODE, {
    limitKind: limit.kind,
    restUntil: limit.restUntil,
    reason: detail.slice(0, 200),
  });
}

/** The limit details carried by a {@link museLimitError}, else undefined. */
export function museLimitFromError(err: unknown): { kind: MuseLimitKind; restUntil: number; reason: string } | undefined {
  if (!isAppError(err) || err.code !== MUSE_LIMIT_CODE || !err.details) return undefined;
  const { limitKind, restUntil, reason } = err.details;
  if (typeof restUntil !== 'number') return undefined;
  return {
    kind: (limitKind as MuseLimitKind) ?? 'daily',
    restUntil,
    reason: typeof reason === 'string' ? reason : '',
  };
}
