import { findMatches } from '../../core/matcher.ts';
import type { Interval } from '../../core/scheduler.ts';
import { CueScheduler, MuteGate } from '../../core/scheduler.ts';
import { activeTerms, parseSettings, record } from '../../core/settings.ts';
import type { Settings } from '../../core/types.ts';
import { inspectNetflixTitle } from './inspect.ts';
import type { NetflixAudioBinding } from './inspect.ts';
import { disconnectSelection, netflixAudioCommand, netflixAudioReport } from './selection.ts';
import type { NetflixAudioStatus } from './status.ts';
import { normalizeCue, timedLines } from './timed-cues.ts';
import type { TimedLine } from './timed-cues.ts';

export function installNetflixAudioPreview(): void {
  let status: NetflixAudioStatus = 'off';
  let token = '';
  let generation = 0;
  let settings: Settings | null = null;
  let lines: TimedLine[] = [];
  let binding: NetflixAudioBinding | null = null;
  let mute: MuteGate | null = null;
  let scheduler: CueScheduler | null = null;
  let pendingIntervals: Interval[] | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchEvents = [
    'pause',
    'playing',
    'seeking',
    'seeked',
    'timeupdate',
    'ratechange',
    'waiting',
    'ended',
  ];
  const resetEvents = ['emptied', 'loadstart', 'durationchange'];

  function report(next: NetflixAudioStatus): void {
    if (next === status) return;
    status = next;
    document.dispatchEvent(new CustomEvent(netflixAudioReport, { detail: { token, status } }));
  }
  function stop(next: NetflixAudioStatus = 'off'): void {
    generation++;
    clearTimeout(timer);
    for (const event of watchEvents) binding?.media.removeEventListener(event, tick);
    for (const event of resetEvents) binding?.media.removeEventListener(event, reset);
    mute?.dispose();
    pendingIntervals = null;
    scheduler = null;
    mute = null;
    binding = null;
    lines = [];
    settings = null;
    report(next);
  }
  function reset(): void {
    stop('changed');
  }
  function tick(): void {
    const current = binding;
    const active = scheduler;
    clearTimeout(timer);
    if (!current || !active) return;
    try {
      if (!current.loaded()) {
        reset();
        return;
      }
      if (!current.clockAligned() || current.media.seeking) {
        active.release();
        report('clock');
      } else {
        if (pendingIntervals) {
          active.setIntervals(pendingIntervals);
          pendingIntervals = null;
        }
        report(active.tick().length ? 'muted' : 'active');
      }
      timer = setTimeout(tick, active.delay());
    } catch {
      stop('error');
    }
  }
  function schedule(): void {
    if (!binding || !scheduler || !settings?.enabled) return;
    const terms = activeTerms(settings);
    const before = settings.beforeMs / 1000;
    const after = settings.afterMs / 1000;
    const duration = binding.duration;
    pendingIntervals = lines.flatMap((cue, index) =>
      findMatches(cue.text, terms).length
        ? [
            {
              start: Math.max(0, cue.start - before),
              end: Math.min(duration, cue.end + after),
              ids: [String(index)],
            },
          ]
        : [],
    );
    tick();
  }
  async function start(id: string, options: Settings): Promise<void> {
    if (!options.enabled) return;
    stop();
    settings = options;
    let current: NetflixAudioBinding | null;
    try {
      current = inspectNetflixTitle(id, 'binding');
    } catch {
      current = null;
    }
    if (!current) {
      stop('track');
      return;
    }
    const attempt = generation;
    try {
      if (!current.clockAligned()) {
        stop('timing');
        return;
      }
      report('loading');
      const capture = await inspectNetflixTitle(id, 'audio');
      if (attempt !== generation) return;
      if (!capture || capture.timing !== 'sample') {
        const reason = capture?.timing;
        stop(
          reason === 'changed' || reason === 'audio-changed'
            ? 'changed'
            : reason === 'line' || reason === 'masked'
              ? 'cue'
              : 'file',
        );
        return;
      }
      const cues = await timedLines(capture.caption);
      if (attempt !== generation) return;
      const observed = normalizeCue(capture.line);
      // Confirm the normal player display against the selected file and both
      // clocks. A repeated line elsewhere in the title is harmless if exactly
      // one matching cue spans this position. Never apply an inferred offset.
      const matches = cues.filter(
        (cue) =>
          cue.start <= capture.media &&
          capture.media < cue.end &&
          normalizeCue(cue.text) === observed,
      );
      if (
        capture.player === null ||
        Math.abs(capture.media - capture.player) > 0.35 ||
        matches.length !== 1 ||
        cues.some((cue) => cue.end > current.duration + 0.5)
      ) {
        stop('timing');
        return;
      }
      if (!current.loaded()) {
        reset();
        return;
      }
      binding = current;
      lines = cues;
      mute = new MuteGate(current.media);
      scheduler = new CueScheduler(current.media, mute);
      for (const event of watchEvents) current.media.addEventListener(event, tick);
      for (const event of resetEvents) current.media.addEventListener(event, reset);
      schedule();
    } catch {
      if (attempt === generation) stop(binding ? 'error' : 'file');
    }
  }
  const command = (event: Event): void => {
    if (!(event instanceof CustomEvent) || event.target !== document) return;
    try {
      const value = record(event.detail);
      if (typeof value.token !== 'string' || !/^[0-9a-f-]{36}$/.test(value.token)) return;
      if (value.action === 'start') {
        if (
          value.confirmed !== true ||
          typeof value.id !== 'string' ||
          !/^[1-9]\d{0,15}$/.test(value.id)
        )
          return;
        const options = parseSettings(value.settings);
        token = value.token;
        void start(value.id, options);
      } else if (value.token === token && value.action === 'stop') stop();
      else if (value.token === token && value.action === 'preferences' && settings) {
        settings = parseSettings(value.settings);
        if (!settings.enabled) stop();
        else schedule();
      }
    } catch {
      stop('error');
    }
  };
  document.addEventListener(netflixAudioCommand, command);
  document.addEventListener(
    disconnectSelection,
    () => {
      stop();
      document.removeEventListener(netflixAudioCommand, command);
      window.removeEventListener('pagehide', reset);
    },
    { once: true },
  );
  window.addEventListener('pagehide', reset, { once: true });
}
