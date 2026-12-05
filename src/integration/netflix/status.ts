export const netflixStatuses = {
  off: 'Subtitle filtering is off on this tab.',
  disabled: 'Filtering is disabled in extension settings.',
  waiting: 'Waiting for an English subtitle line in the current player.',
  language: 'Choose English subtitles or English CC in the Netflix player.',
  unsupported: 'Subtitle filtering unavailable for this player layout.',
  watching: 'Filtering the displayed English subtitles.',
} as const;
export type NetflixStatus = keyof typeof netflixStatuses;
export function validNetflixStatus(value: unknown): value is NetflixStatus {
  return typeof value === 'string' && Object.hasOwn(netflixStatuses, value);
}

export const netflixAudioStatuses = {
  off: 'Audio filtering unavailable until English audio and matching English CC are checked for this title.',
  loading: 'Checking the selected audio, captions and playback clock…',
  active:
    'Audio filtering active. Word timing is used when available. Otherwise a match silences the whole caption cue.',
  muted: 'Audio filtering active. A matching caption cue is being silenced.',
  track: 'Audio filtering unavailable. Select English dialogue audio and matching English CC.',
  cue: 'Audio filtering unavailable. Pause on a distinct spoken line with English CC visible and try again.',
  settling:
    'Audio filtering unavailable while the player is seeking. Pause on a visible English CC line and try again.',
  timing:
    'Audio filtering unavailable. The selected caption times could not be aligned with this player.',
  clock: 'Audio filtering paused while the Netflix player and video clocks differ.',
  changed:
    'Audio filtering unavailable. The title, tracks or video changed. Verify the new selection before restarting.',
  file: 'Audio filtering unavailable. Timed English CC for this selection could not be read.',
  error: 'Audio filtering unavailable. The current mute control could not be attached.',
} as const;
export type NetflixAudioStatus = keyof typeof netflixAudioStatuses;
export function validNetflixAudioStatus(value: unknown): value is NetflixAudioStatus {
  return typeof value === 'string' && Object.hasOwn(netflixAudioStatuses, value);
}
