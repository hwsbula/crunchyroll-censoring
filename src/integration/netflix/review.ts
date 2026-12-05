import { analyse, intervalsFor } from '../../core/engine.ts';
import { digest, LIMITS, parseTimingOffset } from '../../core/settings.ts';
import { netflixStatuses, netflixAudioStatuses } from './status.ts';
import type { NetflixStatus, NetflixAudioStatus } from './status.ts';
import type { Match, Occurrence, PlayerSnapshot, SavedState } from '../../core/types.ts';
import { projectCaptionMatches } from '../caption-display.ts';
import { normalizeCue, spokenInterval } from './timed-cues.ts';
import type { TimedLine } from './timed-cues.ts';

export class NetflixReview {
  readonly instance = crypto.randomUUID();
  readonly title: string;
  readonly audio: boolean;
  readonly seekable: boolean;
  readonly language: string | null;
  readonly session: string;
  readonly track: string;
  readonly cues: Array<TimedLine & { key: string }>;
  rows: Occurrence[] = [];
  offset = 0;
  private timings = new Map<string, { start: number; end: number }>();
  private revision = 0;
  private audioLog = new Set<string>();
  private textLog = new Set<string>();
  private byText = new Map<string, Occurrence[]>();

  private constructor(info: TrackInfo, track: string, cues: NetflixReview['cues']) {
    this.title = info.title;
    this.audio = info.audio;
    this.language = info.language;
    this.session = info.session;
    this.seekable = info.seekable;
    this.track = track;
    this.cues = cues;
  }
  static async create(info: TrackInfo): Promise<NetflixReview> {
    if (
      !/^[1-9]\d{0,15}$/.test(info.title) ||
      typeof info.audio !== 'boolean' ||
      typeof info.seekable !== 'boolean' ||
      typeof info.session !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(info.session) ||
      !(
        info.language === null ||
        (typeof info.language === 'string' && info.language.length <= 35)
      ) ||
      !Array.isArray(info.lines) ||
      !info.lines.length ||
      info.lines.length > LIMITS.cues ||
      typeof info.identity !== 'string' ||
      info.identity.length > 2048
    )
      throw new Error('Invalid Netflix track.');
    let length = 0;
    const times = info.lines.map((line, index) => {
      if (
        !Number.isFinite(line.start) ||
        !Number.isFinite(line.end) ||
        line.start < 0 ||
        line.end <= line.start ||
        line.end > 86400 ||
        typeof line.text !== 'string' ||
        line.text.length > 8000
      )
        throw new Error('Invalid Netflix cue.');
      length += line.text.length;
      if (
        length > LIMITS.trackBytes ||
        (line.spans &&
          (!Array.isArray(line.spans) ||
            line.spans.length > 8000 ||
            line.spans.some(
              (span) =>
                !(
                  Number.isSafeInteger(span.from) &&
                  Number.isSafeInteger(span.to) &&
                  span.from >= 0 &&
                  span.to <= line.text.length &&
                  span.to >= span.from &&
                  span.start >= line.start &&
                  span.end <= line.end &&
                  span.end > span.start
                ),
            )))
      )
        throw new Error('Unsupported caption size or span.');
      return [index, line.start, line.end, line.text, line.spans] as const;
    });
    const track = await digest(
      JSON.stringify(['netflix', info.title, info.identity, await digest(JSON.stringify(times))]),
    );
    const cues = await Promise.all(
      times.map(async ([index, start, end, text, spans]) => ({
        key: await digest(String(index)),
        start,
        end,
        text,
        ...(spans ? { spans } : {}),
      })),
    );
    return new NetflixReview(info, track, cues);
  }
  async update(state: SavedState): Promise<boolean> {
    const version = ++this.revision;
    const rows = await analyse(
      {
        version: this.title,
        tracks: [
          { language: 'en', version: this.title, id: this.track, document: { cues: this.cues } },
        ],
      },
      state,
    );
    if (version !== this.revision) return false;
    this.rows = rows;
    this.byText.clear();
    this.timings.clear();
    const cues = new Map(this.cues.map((cue) => [cue.key, cue]));
    for (const row of rows) {
      this.timings.set(row.id, spokenInterval(cues.get(row.cue)!, row.start, row.end));
      const text = normalizeCue(row.text);
      const group = this.byText.get(text);
      if (group) group.push(row);
      else this.byText.set(text, [row]);
    }
    return true;
  }
  display(text: string, time: number): Match[] | null {
    const matches = this.byText
      .get(normalizeCue(text))
      ?.filter((row) => row.time <= time && time < row.endTime);
    if (!matches?.length || matches.some((row) => row.cue !== matches[0]!.cue)) return null;
    const active = matches.filter((row) => !row.ignored);
    for (const row of active) this.textLog.add(row.id);
    return projectCaptionMatches(matches[0]!.text, text, active);
  }
  logMuted(ids: string[]): void {
    for (const id of ids) if (this.timings.has(id)) this.audioLog.add(id);
  }
  correct(value: unknown): void {
    this.offset = parseTimingOffset(value);
    this.audioLog.clear();
  }
  position(row: Occurrence): number {
    return (this.timings.get(row.id)?.start ?? row.time) + this.offset;
  }
  intervals(state: SavedState, duration: number) {
    const spoken = this.rows.map((row) => ({
      ...row,
      time: this.timings.get(row.id)!.start,
      endTime: this.timings.get(row.id)!.end,
    }));
    return intervalsFor(spoken, { id: this.track }, state, this.offset)
      .map((i) => ({ ...i, end: Math.min(i.end, duration) }))
      .filter((i) => i.start < i.end);
  }
  snapshot(
    media: HTMLVideoElement,
    aligned: boolean,
    subtitles: NetflixStatus,
    audio: NetflixAudioStatus,
  ): PlayerSnapshot & { hasMedia: true } {
    const rows = this.rows.slice(0, LIMITS.occurrences).map((row) => {
      const adjusted = this.position(row);
      return {
        ...row,
        playbackTime: adjusted < 0 || adjusted >= media.duration ? null : adjusted,
        timingUnreliable: !this.seekable || !aligned,
        audioCensored: this.audioLog.has(row.id),
        textCensored: this.textLog.has(row.id),
      };
    });
    return {
      hasMedia: true,
      instance: this.instance,
      episode: this.title,
      version: this.track,
      audioLanguage: this.language,
      subtitleLanguage: subtitles === 'watching' ? 'en' : null,
      mode: 'Netflix',
      audio: {
        phase:
          this.audio && aligned && (audio === 'active' || audio === 'muted')
            ? 'active'
            : 'unavailable',
        reason: netflixAudioStatuses[audio],
      },
      subtitles: {
        phase:
          subtitles === 'watching' ? 'active' : subtitles === 'waiting' ? 'loading' : 'unavailable',
        reason: netflixStatuses[subtitles],
      },
      time: media.currentTime,
      occurrences: rows,
      total: this.rows.length,
      trackSummary: 'Verified English timed text',
      audioTiming: { track: this.audio && aligned ? this.track : null, offset: this.offset },
    };
  }
}
export interface TrackInfo {
  title: string;
  identity: string;
  session: string;
  language: string | null;
  audio: boolean;
  seekable: boolean;
  lines: TimedLine[];
}
