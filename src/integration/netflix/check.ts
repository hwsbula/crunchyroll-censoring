import { inspectNetflixTitle } from './inspect.ts';
import type { NetflixAudioSource, NetflixInfo } from './inspect.ts';
import { NETFLIX_CHECK_ACCESS, watchPage } from '../services.ts';

const audioSources = {
  player: 'Netflix player',
  browser: 'browser audio track',
  conflict: 'conflicting audio metadata',
  unavailable: 'audio metadata unavailable',
} satisfies Record<NetflixAudioSource, string>;

export function validNetflixAudioSource(value: unknown): value is NetflixAudioSource {
  return typeof value === 'string' && Object.hasOwn(audioSources, value);
}

export function netflixAudioSourceLabel(source: NetflixAudioSource): string {
  return audioSources[source];
}

export async function checkNetflixTitle(tabId: number, id: string): Promise<NetflixInfo> {
  const stillCurrent = async (): Promise<boolean> => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const page = watchPage(tab?.url);
    return tab?.id === tabId && page?.service === 'netflix' && page.id === id;
  };
  if (!(await chrome.permissions.contains(NETFLIX_CHECK_ACCESS)))
    throw new Error('Allow Netflix player checks in Settings first.');
  if (!(await stillCurrent()))
    throw new Error('Open the popup on the Netflix title you want to check.');
  let [frame] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    world: 'MAIN',
    func: inspectNetflixTitle,
    args: [id],
  });
  // Netflix removes the caption layer between lines. Sample briefly on this
  // explicit check, pinning all retries to the original document and title.
  const deadline = performance.now() + 3500;
  while (
    frame?.result &&
    !frame.result.textLayer &&
    frame.documentId &&
    ['cc', 'subtitles'].includes(frame.result.kind) &&
    performance.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    if (!(await stillCurrent()))
      throw new Error('The active title changed. Check the player again.');
    [frame] = await chrome.scripting.executeScript({
      target: { tabId, documentIds: [frame.documentId] },
      world: 'MAIN',
      func: inspectNetflixTitle,
      args: [id],
    });
  }
  if (!(await stillCurrent())) throw new Error('The active title changed. Check the player again.');
  const report = frame?.result;
  if (frame?.frameId !== 0 || !report)
    throw new Error(
      'Could not identify one player for this title. Start playback and check again.',
    );
  // Page-world results are untrusted. Display only short language tags, known
  // roles and booleans. Never forward the page object to extension storage.
  const tag = (value: unknown): boolean =>
    value === null ||
    (typeof value === 'string' &&
      value.length <= 35 &&
      /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i.test(value));
  if (
    !tag(report.audio) ||
    !validNetflixAudioSource(report.audioSource) ||
    !tag(report.subtitles) ||
    !['cc', 'subtitles', 'unknown', 'off', 'forced', 'image'].includes(report.kind) ||
    (report.englishCC !== null && typeof report.englishCC !== 'boolean') ||
    !['unavailable', 'none-ahead', 'ahead'].includes(report.nativeCues) ||
    typeof report.textLayer !== 'boolean'
  )
    throw new Error('The Netflix player returned an unsupported report.');
  return {
    nativeCues: report.nativeCues,
    audio: report.audio,
    audioSource: report.audioSource,
    subtitles: report.subtitles,
    kind: report.kind,
    englishCC: report.englishCC,
    textLayer: report.textLayer,
  };
}
