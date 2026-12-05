import { CueScheduler, MuteGate } from '../../core/scheduler.ts';
import type { Interval } from '../../core/scheduler.ts';
import { record } from '../../core/settings.ts';
import { inspectNetflixTitle } from './inspect.ts';
import type { NetflixAudioBinding } from './inspect.ts';
import {
  disconnectSelection,
  netflixAudioCommand,
  netflixAudioReport,
  netflixTimedTrack,
  netflixMuted,
} from './selection.ts';
import type { NetflixAudioStatus } from './status.ts';
import { normalizeCue, timedLines } from './timed-cues.ts';

export function installNetflixAudioPreview(): void {
  let status: NetflixAudioStatus = 'off';
  let token = '';
  let generation = 0;
  let binding: NetflixAudioBinding | null = null;
  let session = '';
  let audioRequested = false;
  let mute: MuteGate | null = null;
  let scheduler: CueScheduler | null = null;
  let pendingIntervals: Interval[] | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scheduled = false;
  let lastMuted = '';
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
    session = '';
    scheduled = false;
    lastMuted = '';
    document.dispatchEvent(
      new CustomEvent(netflixTimedTrack, {
        detail: { token, clear: true, reason: next, audio: audioRequested },
      }),
    );
    report(audioRequested ? next : 'off');
  }
  function reset(): void {
    stop('changed');
  }
  function tick(): void {
    clearTimeout(timer);
    if (!binding) return;
    try {
      if (!binding.loaded()) return reset();
      if (scheduler) {
        if (!binding.clockAligned() || binding.media.seeking) {
          scheduler.release();
          lastMuted = '';
          report('clock');
        } else {
          if (pendingIntervals) {
            scheduler.setIntervals(pendingIntervals);
            pendingIntervals = null;
          }
          const muted = scheduler.tick();
          const key = muted.join(',');
          if (key && key !== lastMuted)
            document.dispatchEvent(
              new CustomEvent(netflixMuted, { detail: { token, session, ids: muted } }),
            );
          lastMuted = key;
          report(!scheduled ? 'loading' : muted.length ? 'muted' : 'active');
        }
      }
      timer = setTimeout(tick, scheduler?.delay() ?? 200);
    } catch {
      stop('error');
    }
  }
  async function start(id: string, audio: boolean): Promise<void> {
    stop();
    audioRequested = audio;
    const attempt = generation;
    try {
      const current = inspectNetflixTitle(id, audio ? 'binding' : 'text-binding');
      if (!current) return stop('track');
      if (!current.loaded()) return reset();
      if (!current.clockAligned()) return stop('timing');
      if (audio) report('loading');
      const capture = await inspectNetflixTitle(id, audio ? 'audio' : 'text');
      if (attempt !== generation) return;
      if (!capture || capture.timing !== 'sample') {
        const reason = capture?.timing;
        return stop(
          reason === 'changed' || reason === 'audio-changed'
            ? 'changed'
            : reason === 'pause'
              ? 'settling'
              : reason === 'line' || reason === 'masked'
                ? 'cue'
                : 'file',
        );
      }
      const lines = await timedLines(capture.caption);
      if (attempt !== generation) return;
      const matches = lines.filter(
        (cue) =>
          cue.start <= capture.media &&
          capture.media < cue.end &&
          normalizeCue(cue.text) === normalizeCue(capture.line),
      );
      if (
        capture.player === null ||
        Math.abs(capture.media - capture.player) > 0.35 ||
        matches.length !== 1 ||
        lines.some((cue) => cue.end > current.duration + 0.5)
      )
        return stop('timing');
      if (!current.loaded()) return reset();
      binding = current;
      session = crypto.randomUUID();
      if (audio) {
        mute = new MuteGate(current.media);
        scheduler = new CueScheduler(current.media, mute);
      }
      for (const event of watchEvents) current.media.addEventListener(event, tick);
      for (const event of resetEvents) current.media.addEventListener(event, reset);
      document.dispatchEvent(
        new CustomEvent(netflixTimedTrack, {
          detail: {
            token,
            session,
            title: id,
            identity: current.identity,
            lines,
            audio,
            language: capture.audio,
            seekable: !!current.seek,
          },
        }),
      );
      tick();
    } catch {
      if (attempt === generation) stop(binding ? 'error' : 'file');
    }
  }
  const command = (event: Event): void => {
    if (!(event instanceof CustomEvent) || event.target !== document) return;
    try {
      const value = record(event.detail);
      if (typeof value.token !== 'string' || !/^[0-9a-f-]{36}$/.test(value.token)) return;
      if (value.action === 'automatic') {
        if (
          binding ||
          status === 'loading' ||
          typeof value.id !== 'string' ||
          !/^[1-9]\d{0,15}$/.test(value.id)
        )
          return;
        const englishAudio = inspectNetflixTitle(value.id, 'binding');
        const audio = englishAudio?.pairedAudio === true;
        const candidate = englishAudio ?? inspectNetflixTitle(value.id, 'text-binding');
        if (!candidate?.loaded() || !candidate.clockAligned() || candidate.media.seeking) return;
        token = value.token;
        event.preventDefault();
        void start(value.id, audio);
      } else if (value.action === 'start' || value.action === 'review') {
        if (
          (value.action === 'start' && value.confirmed !== true) ||
          typeof value.id !== 'string' ||
          !/^[1-9]\d{0,15}$/.test(value.id)
        )
          return;
        token = value.token;
        void start(value.id, value.action === 'start');
      } else if (value.token === token) {
        if (value.action === 'stop') return stop();
        if (!binding || value.session !== session || !binding.loaded()) return;
        if (value.action === 'intervals' && scheduler && Array.isArray(value.intervals)) {
          if (
            value.intervals.length > 20000 ||
            !value.intervals.every(
              (interval: Interval) =>
                interval &&
                Number.isFinite(interval.start) &&
                Number.isFinite(interval.end) &&
                interval.start >= 0 &&
                interval.end > interval.start &&
                interval.end <= binding!.duration &&
                Array.isArray(interval.ids) &&
                interval.ids.length === 1 &&
                typeof interval.ids[0] === 'string' &&
                interval.ids[0].length <= 256,
            )
          )
            return;
          scheduled = true;
          pendingIntervals = value.intervals;
          tick();
        } else if (value.action === 'check' && binding.clockAligned()) event.preventDefault();
        else if (
          value.action === 'seek' &&
          typeof value.time === 'number' &&
          Number.isFinite(value.time) &&
          value.time >= 0 &&
          value.time < binding.duration &&
          binding.seek &&
          binding.clockAligned()
        ) {
          // The isolated MediaSeeker observes completion and times out if the SDK rejects.
          void Promise.resolve(binding.seek(value.time)).catch(() => undefined);
          event.preventDefault();
        }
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
  window.addEventListener('pagehide', reset);
}
