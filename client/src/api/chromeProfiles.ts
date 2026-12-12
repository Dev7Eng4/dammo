import { API_V1 } from './config';
import { fetchJson, withSignal, type FetchOptions } from './http';
import type {
  ChromeProfile,
  MuseMediaKind,
  ChromeProfilesResponse,
  CreateChromeProfilePayload,
  UpdateChromeProfileLlmsPayload,
  UpdateChromeProfilePayload,
} from '../types/chromeProfile';

export function fetchChromeProfiles(options?: FetchOptions) {
  return fetchJson<ChromeProfilesResponse>(
    `${API_V1}/chrome-profiles`,
    withSignal(undefined, options),
  );
}

export function createChromeProfile(payload: CreateChromeProfilePayload) {
  return fetchJson<{ item: ChromeProfile }>(`${API_V1}/chrome-profiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function updateChromeProfile(id: string, payload: UpdateChromeProfilePayload) {
  return fetchJson<{ item: ChromeProfile }>(`${API_V1}/chrome-profiles/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function updateChromeProfileLlms(id: string, payload: UpdateChromeProfileLlmsPayload) {
  return fetchJson<{ item: ChromeProfile }>(`${API_V1}/chrome-profiles/${id}/llms`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/** Rest a profile for Muse by hand for `hours` hours (one media). */
export function setChromeProfileMuseRest(id: string, media: MuseMediaKind, hours: number) {
  return fetchJson<{ item: ChromeProfile }>(`${API_V1}/chrome-profiles/${id}/muse-rest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ media, hours }),
  });
}

/** End a Muse rest early (one media, or both). */
export function clearChromeProfileMuseRest(id: string, media?: MuseMediaKind) {
  const query = media ? `?media=${media}` : '';
  return fetchJson<{ item: ChromeProfile }>(`${API_V1}/chrome-profiles/${id}/muse-rest${query}`, { method: 'DELETE' });
}

export function deleteChromeProfile(id: string) {
  return fetchJson<{ item: ChromeProfile }>(`${API_V1}/chrome-profiles/${id}`, { method: 'DELETE' });
}

export function openChromeProfile(id: string) {
  return fetchJson<{ item: ChromeProfile }>(`${API_V1}/chrome-profiles/${id}/open`, {
    method: 'POST',
  });
}
