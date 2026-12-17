import type { LlmBrowserProvider, LlmBrowserSession, LlmSessionStatus } from './types.js';

const sessions = new Map<string, LlmBrowserSession>();

function sessionKey(profileId: string, provider: LlmBrowserProvider): string {
  return `${profileId}:${provider}`;
}

export function getLlmBrowserSession(
  profileId: string,
  provider: LlmBrowserProvider,
): LlmBrowserSession | undefined {
  return sessions.get(sessionKey(profileId, provider));
}

export function requireLlmBrowserSession(
  profileId: string,
  provider: LlmBrowserProvider,
): LlmBrowserSession {
  const session = getLlmBrowserSession(profileId, provider);
  if (!session) {
    throw new Error('LLM browser session not found');
  }
  return session;
}

export function upsertLlmBrowserSession(profileId: string, provider: LlmBrowserProvider): LlmBrowserSession {
  const key = sessionKey(profileId, provider);
  const existing = sessions.get(key);
  if (existing) {
    return existing;
  }

  const session: LlmBrowserSession = {
    profileId,
    provider,
    openedAt: new Date().toISOString(),
    status: 'idle',
  };
  sessions.set(key, session);
  return session;
}

/**
 * Status bookkeeping only. The session is dropped when the profile's Chrome window closes
 * (clearLlmBrowserSessionsForProfile), often in the middle of a request: throwing here would replace the
 * request's real error ("page closed"…) with "session not found", so a missing session is left as is.
 */
export function setLlmBrowserSessionStatus(
  profileId: string,
  provider: LlmBrowserProvider,
  status: LlmSessionStatus,
  extra?: Pick<LlmBrowserSession, 'pendingBaselineBlockCount'>,
): LlmBrowserSession {
  const session = getLlmBrowserSession(profileId, provider);
  if (!session) return { profileId, provider, openedAt: new Date().toISOString(), status, ...extra };
  const next = { ...session, status, ...extra };
  sessions.set(sessionKey(profileId, provider), next);
  return next;
}

export function clearLlmBrowserSessionPendingBaseline(
  profileId: string,
  provider: LlmBrowserProvider,
): LlmBrowserSession {
  // Same as the status: a window closed mid-request must not hide the request's own error.
  const session = getLlmBrowserSession(profileId, provider);
  if (!session) return { profileId, provider, openedAt: new Date().toISOString(), status: 'idle' };
  const { pendingBaselineBlockCount: _removed, ...rest } = session;
  const next = rest as LlmBrowserSession;
  sessions.set(sessionKey(profileId, provider), next);
  return next;
}

export function clearLlmBrowserSession(profileId: string, provider: LlmBrowserProvider): void {
  sessions.delete(sessionKey(profileId, provider));
}

export function clearLlmBrowserSessionsForProfile(profileId: string): void {
  for (const key of sessions.keys()) {
    if (key.startsWith(`${profileId}:`)) {
      sessions.delete(key);
    }
  }
}
