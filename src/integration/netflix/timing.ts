import { normalizeCue, timedLines } from './timed-cues.ts';
import type { TimedLine } from './timed-cues.ts';
import { LIMITS, record } from '../../core/settings.ts';
import { NETFLIX_CHECK_ACCESS, watchPage } from '../services.ts';
import { netflixAudioSourceLabel, validNetflixAudioSource } from './check.ts';
import { inspectNetflixTitle } from './inspect.ts';
import type { NetflixTimingSample, TimingFailure } from './inspect.ts';

export class NetflixTimingError extends Error {}

const failureMessages = {
  'select-cc': 'Select English closed captions in Netflix first.',
  pause: 'Pause on a visible English closed-caption line.',
  line: 'No single text caption was visible. Pause on one line and retry.',
  masked: 'Pause on a caption without a masked word for exact text comparison.',
  'track-id': 'Netflix exposed the English CC selection without a usable track ID.',
  'no-file':
    'No caption file was exposed for this English CC track. Try switching subtitles off and back to English CC, then pause on a spoken line.',
  'unsupported-url': 'Netflix listed this CC file at an unsupported resource address.',
  'search-limit': 'Netflix’s player state was too large to verify a single CC file.',
  ambiguous:
    'Netflix listed multiple files for this CC track. Its completed requests did not identify a single file.',
  read: 'The selected caption file could not be read through Netflix’s normal page access.',
  changed: 'The player, subtitle track or playback position changed. Pause and retry.',
  'audio-changed': 'The selected audio track changed during the check. Pause and retry.',
} satisfies Record<TimingFailure, string>;

function clock(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 86400;
}

export async function checkNetflixTiming(tabId: number, id: string): Promise<string> {
  const current = async (): Promise<boolean> => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const title = watchPage(tab?.url);
    return tab?.id === tabId && title?.service === 'netflix' && title.id === id;
  };
  if (!(await chrome.permissions.contains(NETFLIX_CHECK_ACCESS)) || !(await current()))
    throw new NetflixTimingError('Open an authorized Netflix watch tab and try again.');
  const [frame] = await chrome.scripting.executeScript<
    [string, 'timing'],
    Promise<NetflixTimingSample> | null
  >({
    target: { tabId, frameIds: [0] },
    world: 'MAIN',
    func: inspectNetflixTitle,
    args: [id, 'timing'],
  });
  if (!(await current()))
    throw new NetflixTimingError('The active title changed. Check timing again.');
  if (frame?.frameId !== 0 || !frame.result)
    throw new NetflixTimingError('The current Netflix player could not be identified.');
  const sample = record(frame.result);
  if (typeof sample.timing === 'string' && Object.hasOwn(failureMessages, sample.timing))
    throw new NetflixTimingError(failureMessages[sample.timing as TimingFailure]);
  if (
    sample.timing !== 'sample' ||
    typeof sample.caption !== 'string' ||
    sample.caption.length > LIMITS.trackBytes ||
    typeof sample.line !== 'string' ||
    !sample.line.trim() ||
    sample.line.length > 8000 ||
    !clock(sample.media) ||
    (sample.player !== null && !clock(sample.player)) ||
    !validNetflixAudioSource(sample.audioSource) ||
    (sample.audio !== null &&
      (typeof sample.audio !== 'string' ||
        sample.audio.length > 35 ||
        !/^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i.test(sample.audio)))
  )
    throw new NetflixTimingError('Netflix returned an unsupported timing sample.');
  let cues: TimedLine[];
  try {
    cues = await timedLines(sample.caption);
  } catch {
    throw new NetflixTimingError('The selected file does not expose supported caption times.');
  }
  const line = normalizeCue(sample.line);
  const matches = cues.filter((cue) => normalizeCue(cue.text) === line);
  if (matches.length !== 1)
    throw new NetflixTimingError(
      matches.length
        ? 'This caption repeats in the selected file. Try a longer, distinct line.'
        : 'The visible text did not match the selected caption file. Try a different line.',
    );
  if (!(await current()))
    throw new NetflixTimingError('The active title changed. Check timing again.');
  const cue = matches[0]!;
  const seconds = (value: number) => value.toFixed(3) + ' s';
  const delta =
    sample.media < cue.start ? sample.media - cue.start : Math.max(sample.media - cue.end, 0);
  const relation =
    delta === 0
      ? 'Video time is inside the cue.'
      : 'Video time is ' +
        seconds(Math.abs(delta)) +
        (delta < 0 ? ' before' : ' after') +
        ' the cue.';
  return [
    `Selected English CC cue ${seconds(cue.start)}–${seconds(cue.end)}.`,
    `Video ${seconds(sample.media)}. Netflix player ${sample.player === null ? 'unavailable' : seconds(sample.player)}.`,
    relation,
    `Selected audio ${sample.audio ?? 'unresolved'} (${netflixAudioSourceLabel(sample.audioSource)}).`,
  ].join(' ');
}
