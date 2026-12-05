import { episodeId, SITE_ORIGIN } from './metadata.ts';

export const NETFLIX_ORIGIN = 'https://www.netflix.com';
export const NETFLIX_AUTO = 'netflix.auto-subtitles.v1';
export const NETFLIX_CHECK_ACCESS: chrome.permissions.Permissions = {
  permissions: ['scripting'],
  origins: [NETFLIX_ORIGIN + '/*'],
};

export function watchPage(
  value?: string,
): { service: 'crunchyroll' | 'netflix'; id: string } | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.origin === SITE_ORIGIN) {
      const id = episodeId(value);
      return id ? { service: 'crunchyroll', id } : null;
    }
    if (url.origin === NETFLIX_ORIGIN) {
      const id = /^\/watch\/([1-9]\d{0,15})\/?$/.exec(url.pathname)?.[1];
      if (id) return { service: 'netflix', id };
    }
  } catch {
    // Chrome can omit or withhold the active tab URL.
  }
  return null;
}
