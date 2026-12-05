// This function is serialized into the main frame by Chrome. Keep runtime
// dependencies inside the function and return only the declared scalar fields.
interface NetflixTrack {
  bcp47?: unknown;
  trackId?: unknown;
  id?: unknown;
  isNoneTrack?: boolean;
  isForcedNarrative?: boolean;
  isImageBased?: boolean;
  rawTrackType?: unknown;
}
interface NetflixAudioTrack {
  bcp47?: unknown;
  language?: unknown;
  displayName?: unknown;
  trackType?: unknown;
  trackId?: unknown;
  id?: unknown;
}
interface NetflixPlayer {
  getMovieId?(): unknown;
  getAudioTrack?(): NetflixAudioTrack | null;
  getAudioTrackList?(): NetflixAudioTrack[];
  getCurrentTime?(): unknown;
  getTimedTextTrack?(): NetflixTrack | null;
  getTextTrack?(): NetflixTrack | null;
  getTimedTextTrackList?(): NetflixTrack[];
  getTextTrackList?(): NetflixTrack[];
}
interface NetflixDirectory {
  getAllPlayerSessionIds?(): string[];
  getVideoPlayerBySessionId?(id: string): NetflixPlayer | null;
}
export type SubtitleKind = 'unknown' | 'off' | 'forced' | 'image' | 'cc' | 'subtitles';
export type NetflixAudioSource = 'player' | 'browser' | 'conflict' | 'unavailable';
export interface NetflixInfo {
  audio: string | null;
  audioSource: NetflixAudioSource;
  subtitles: string | null;
  kind: SubtitleKind;
  englishCC: boolean | null;
  textLayer: boolean;
  nativeCues: 'unavailable' | 'none-ahead' | 'ahead';
}
type CaptionLookupFailure =
  'track-id' | 'no-file' | 'unsupported-url' | 'search-limit' | 'ambiguous';
export type TimingFailure =
  | CaptionLookupFailure
  | 'select-cc'
  | 'pause'
  | 'line'
  | 'masked'
  | 'read'
  | 'changed'
  | 'audio-changed';
export type NetflixTimingSample =
  | { timing: TimingFailure }
  | {
      timing: 'sample';
      caption: string;
      line: string;
      media: number;
      player: number | null;
      audio: string | null;
      audioSource: NetflixAudioSource;
    };

export interface NetflixAudioBinding {
  media: HTMLVideoElement;
  duration: number;
  loaded: () => boolean;
  clockAligned: () => boolean;
}
export function inspectNetflixTitle(
  expectedId: string,
  detailed: 'binding',
): NetflixAudioBinding | null;
export function inspectNetflixTitle(
  expectedId: string,
  detailed: 'timing' | 'audio',
): Promise<NetflixTimingSample> | null;
export function inspectNetflixTitle(expectedId: string, detailed?: boolean): NetflixInfo | null;
export function inspectNetflixTitle(
  expectedId: string,
  detailed: boolean | 'timing' | 'audio' | 'binding' = true,
): NetflixInfo | NetflixAudioBinding | Promise<NetflixTimingSample> | null {
  if (
    location.origin !== 'https://www.netflix.com' ||
    location.pathname.replace(/\/$/, '') !== '/watch/' + expectedId
  )
    return null;
  const host = window as Window & {
    netflix?: {
      appContext?: {
        state?: {
          playerApp?: {
            getAPI?(): { videoPlayer?: NetflixDirectory };
            getState?(): {
              videoPlayer?: { cadmiumPlayerRepository?: { playersById?: Record<string, unknown> } };
            };
          };
        };
      };
    };
  };
  try {
    const app = host.netflix?.appContext?.state?.playerApp;
    const directory = app?.getAPI?.()?.videoPlayer;
    const ids = directory?.getAllPlayerSessionIds?.();
    if (!Array.isArray(ids) || ids.length > 32) return null;
    const matches = ids
      .filter((id) => typeof id === 'string' && id.length <= 128)
      .map((id) => ({ id, player: directory?.getVideoPlayerBySessionId?.(id) }))
      .filter(({ player }) => String(player?.getMovieId?.()) === expectedId);
    if (matches.length !== 1) return null;
    const { id: sessionId, player } = matches[0]!;
    if (!player) return null;
    const language = (value: unknown): string | null =>
      typeof value === 'string' &&
      /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/i.test(value) &&
      value.length <= 35
        ? value
        : null;
    const currentTrack = (): NetflixTrack | null | undefined =>
      player.getTimedTextTrack ? player.getTimedTextTrack() : player.getTextTrack?.();
    const selected = currentTrack();
    const tracks =
      detailed !== true
        ? undefined
        : player.getTimedTextTrackList
          ? player.getTimedTextTrackList()
          : player.getTextTrackList?.();
    const role = (track: NetflixTrack): string =>
      typeof track.rawTrackType === 'string' ? track.rawTrackType.toLowerCase() : '';
    const title = detailed ? document.getElementById(expectedId) : null;
    const videos = title?.querySelectorAll(':scope > video');
    const video =
      videos?.length === 1 && videos[0] instanceof HTMLVideoElement ? videos[0] : undefined;
    type NativeAudio = { enabled: boolean; language: string; id?: string };
    const audioSelection = (): {
      audio: string | null;
      audioSource: NetflixAudioSource;
      identity: string;
      dialogue: boolean;
    } => {
      let selectedAudio: NetflixAudioTrack | null | undefined;
      try {
        selectedAudio = player.getAudioTrack?.();
      } catch {
        // The selected player getter may be absent or unavailable during initialization.
      }
      const locale = (value: unknown): string | null => {
        const tag = language(value);
        if (!tag) return null;
        try {
          const canonical = new Intl.Locale(tag).toString();
          return /^(?:und|mul|zxx)(?:-|$)/.test(canonical) ? null : canonical;
        } catch {
          return null;
        }
      };
      const label =
        typeof selectedAudio?.displayName === 'string' && selectedAudio.displayName.length <= 128
          ? selectedAudio.displayName.trim()
          : '';
      // Labels here come only from the selected audio object, never the UI locale,
      // subtitle selection or the audio catalog. Accept narrow established names.
      const named = /^(english|japanese)(?:\s+\[original\])?$/i.exec(label)?.[1]?.toLowerCase();
      const fromPlayer =
        locale(selectedAudio?.bcp47) ??
        locale(selectedAudio?.language) ??
        (named === 'english' ? 'en' : named === 'japanese' ? 'ja' : null);
      const native = (
        video as (HTMLVideoElement & { audioTracks?: ArrayLike<NativeAudio> }) | undefined
      )?.audioTracks;
      const enabled =
        native && native.length <= 64 ? Array.from(native).filter((track) => track.enabled) : [];
      const fromBrowser = enabled.length === 1 ? locale(enabled[0]?.language) : null;
      const conflict =
        !!fromPlayer && !!fromBrowser && fromPlayer.split('-')[0] !== fromBrowser.split('-')[0];
      const audio = conflict ? null : (fromPlayer ?? fromBrowser);
      const audioSource = conflict
        ? 'conflict'
        : fromPlayer
          ? 'player'
          : fromBrowser
            ? 'browser'
            : 'unavailable';
      const track = selectedAudio?.trackId ?? selectedAudio?.id;
      const id =
        typeof track === 'string' && track.length > 0 && track.length <= 256
          ? track
          : typeof track === 'number' && Number.isSafeInteger(track)
            ? track
            : null;
      const role =
        typeof selectedAudio?.trackType === 'string' && selectedAudio.trackType.length <= 32
          ? selectedAudio.trackType
          : '';
      const nativeId =
        enabled.length === 1 && typeof enabled[0]?.id === 'string' && enabled[0].id.length <= 256
          ? enabled[0].id
          : null;
      // Compare local identities across the async read. They never leave the page.
      return {
        audio,
        audioSource,
        dialogue:
          audioSource === 'player' &&
          (id !== null || !!label) &&
          !/description|commentary/i.test(label) &&
          !/assistive|commentary|descriptive/i.test(role),
        identity: JSON.stringify([id, label, role, nativeId, fromPlayer, fromBrowser]),
      };
    };
    const kind: SubtitleKind = !selected
      ? 'unknown'
      : selected.isNoneTrack
        ? 'off'
        : selected.isImageBased
          ? 'image'
          : selected.isForcedNarrative
            ? 'forced'
            : role(selected) === 'closedcaptions'
              ? 'cc'
              : role(selected) === 'subtitles'
                ? 'subtitles'
                : 'unknown';
    const subtitles = selected?.isNoneTrack ? null : language(selected?.bcp47);
    const selection = detailed ? audioSelection() : null;
    const trackId = (info: NetflixTrack | null | undefined): string | null => {
      const id = info?.trackId ?? info?.id;
      return typeof id === 'string' && id.length > 0 && id.length <= 256 ? id : null;
    };
    const track = trackId(selected);
    const ccSelected = kind === 'cc' && /^en(?:-|$)/i.test(subtitles ?? '');
    const audioPreview = detailed === 'audio' || detailed === 'binding';
    const realClock = (): number | null => {
      const milliseconds = player.getCurrentTime?.();
      return typeof milliseconds === 'number' && Number.isFinite(milliseconds) && milliseconds >= 0
        ? milliseconds / 1000
        : null;
    };
    if (detailed === 'binding') {
      if (
        !video ||
        !selection?.dialogue ||
        !/^en(?:-|$)/i.test(selection.audio ?? '') ||
        !ccSelected ||
        !track ||
        !Number.isFinite(video.duration) ||
        video.duration <= 0 ||
        video.readyState < 1 ||
        !video.currentSrc
      )
        return null;
      const audioRegion = new Intl.Locale(selection.audio!).region;
      const captionRegion = new Intl.Locale(subtitles!).region;
      if (audioRegion && captionRegion && audioRegion !== captionRegion) return null;
      const selectedAudio = player.getAudioTrack?.();
      if ((selectedAudio?.trackId ?? selectedAudio?.id) == null) {
        const list = player.getAudioTrackList?.();
        if (
          !Array.isArray(list) ||
          list.length > 64 ||
          !selectedAudio?.displayName ||
          list.filter((entry) => entry?.displayName === selectedAudio.displayName).length !== 1
        )
          return null;
      }
      const source = video.currentSrc;
      const duration = video.duration;
      return {
        media: video,
        duration,
        loaded: () => {
          const live = currentTrack();
          return (
            location.pathname.replace(/\/$/, '') === '/watch/' + expectedId &&
            directory?.getVideoPlayerBySessionId?.(sessionId) === player &&
            String(player.getMovieId?.()) === expectedId &&
            document.getElementById(expectedId) === title &&
            title?.querySelector(':scope > video') === video &&
            video.currentSrc === source &&
            video.duration === duration &&
            !!live &&
            trackId(live) === track &&
            live.bcp47 === subtitles &&
            role(live) === 'closedcaptions' &&
            !live.isNoneTrack &&
            !live.isImageBased &&
            !live.isForcedNarrative &&
            audioSelection().identity === selection.identity
          );
        },
        clockAligned: () => {
          const time = realClock();
          return time !== null && Math.abs(time - video.currentTime) <= 0.35;
        },
      };
    }
    if (detailed === 'timing' || detailed === 'audio')
      return (async (): Promise<NetflixTimingSample> => {
        if (kind !== 'cc' || !/^en(?:-|$)/i.test(subtitles ?? '')) return { timing: 'select-cc' };
        if (
          !video ||
          (!audioPreview && !video.paused) ||
          video.seeking ||
          !Number.isFinite(video.currentTime)
        )
          return { timing: 'pause' };
        const layers = title?.querySelectorAll(':scope > .player-timedtext');
        const group = layers?.[0]?.children;
        if (
          layers?.length !== 1 ||
          group?.length !== 1 ||
          !group[0]?.matches('.player-timedtext-text-container')
        )
          return { timing: 'line' };
        // Flatten the observed plain text spans with their explicit break nodes.
        const text = (element: Element): string => {
          const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
          );
          let line = '';
          let visited = 0;
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (++visited > 512) return '';
            if (node instanceof Text) line += node.data;
            else if (node instanceof HTMLBRElement) line += '\n';
            else if (!(node instanceof HTMLSpanElement)) return '';
            if (line.length > 8000) return '';
          }
          return line.trim();
        };
        const captionGroup = group[0];
        const line = text(captionGroup);
        if (!line) return { timing: 'line' };
        if (line.includes('****')) return { timing: 'masked' };
        if (!track) return { timing: 'track-id' };
        const media = video.currentTime;
        const clock = realClock();
        try {
          let root: unknown;
          try {
            const state = app?.getState?.()?.videoPlayer?.cadmiumPlayerRepository?.playersById;
            root = state && Object.hasOwn(state, sessionId) ? state[sessionId] : undefined;
          } catch {
            // The selected player can still expose descriptors directly.
          }
          // Look only on the selected track, its current player, and this player's
          // repository entry. The same Netflix track ID can recur in other titles.
          const pending = [selected, player, root].map((value) => ({ value, depth: 0 }));
          const seen = new WeakSet<object>();
          const groups = new Map<string, string[]>();
          let descriptorFound = false;
          let truncated = false;
          const captionProfile = /^(?:imsc1\.1|webvtt-lssdh-ios8|dfxp-ls-sdh|simplesdh)$/;
          const enqueue = (value: unknown, depth: number): void => {
            if (
              !value ||
              typeof value !== 'object' ||
              seen.has(value) ||
              value instanceof Node ||
              value instanceof ArrayBuffer ||
              ArrayBuffer.isView(value)
            )
              return;
            seen.add(value);
            if (depth > 20 || pending.length >= 8192) truncated = true;
            else pending.push({ value, depth });
          };
          for (let i = 0; i < pending.length; i++) {
            const { value, depth } = pending[i]!;
            if (!value || typeof value !== 'object') continue;
            // Read data properties only. Leave page getters, playback profiles
            // and request logic alone.
            let data: Record<string, PropertyDescriptor>;
            try {
              data = Object.getOwnPropertyDescriptors(value);
            } catch {
              continue;
            }
            const type: unknown = data.type?.value;
            const profile: unknown = data.profile?.value;
            const urls: unknown = data.urls?.value;
            if (
              (data.trackId?.value ?? data.id?.value) === track &&
              (type === 'timedtext' ||
                (typeof profile === 'string' && captionProfile.test(profile))) &&
              Array.isArray(urls)
            ) {
              descriptorFound = true;
              const mirrors = new Set<string>();
              for (const candidate of urls.slice(0, 16)) {
                const raw: unknown =
                  candidate && Object.getOwnPropertyDescriptor(candidate, 'url')?.value;
                if (typeof raw !== 'string' || raw.length > 8192 || !URL.canParse(raw)) continue;
                const url = new URL(raw);
                if (
                  url.protocol === 'https:' &&
                  !url.port &&
                  !url.username &&
                  !url.password &&
                  /(?:^|\.)nflxvideo\.net$/.test(url.hostname)
                ) {
                  url.hash = '';
                  mirrors.add(url.href);
                }
              }
              if (mirrors.size) {
                const key = JSON.stringify([...mirrors].sort());
                if (!groups.has(key)) groups.set(key, [...mirrors]);
                if (groups.size > 16) return { timing: 'ambiguous' };
              }
            }
            for (const property of Object.values(data)) enqueue(property.value, depth + 1);
          }
          if (!groups.size)
            return {
              timing: truncated ? 'search-limit' : descriptorFound ? 'unsupported-url' : 'no-file',
            };

          const variants = [...groups.values()];
          const candidates = new Set(variants.flat());
          // Match exact URLs against completed page requests. These entries
          // disambiguate known caption descriptors and never supply new URLs.
          const requested = new Set(
            performance
              .getEntriesByType('resource')
              .filter(
                (entry) =>
                  candidates.has(entry.name) &&
                  entry instanceof PerformanceResourceTiming &&
                  entry.responseEnd > 0 &&
                  ['fetch', 'xmlhttprequest', 'track'].includes(entry.initiatorType) &&
                  (!entry.responseStatus ||
                    (entry.responseStatus >= 200 && entry.responseStatus < 300)),
              )
              .map((entry) => entry.name),
          );
          let resource: string | undefined;
          if (requested.size === 1) resource = [...requested][0];
          else if (variants.length === 1 && !truncated) {
            const mirrors = variants[0]!;
            resource = mirrors.find((url) => requested.has(url)) ?? mirrors[0];
          }
          if (!resource) return { timing: truncated ? 'search-limit' : 'ambiguous' };
          const signal = AbortSignal.timeout(6000);
          const response = await fetch(resource, {
            credentials: 'omit',
            redirect: 'error',
            referrerPolicy: 'no-referrer',
            cache: 'no-store',
            signal,
          });
          if (
            !response.ok ||
            !response.body ||
            /^(?:audio|video|image)\//i.test(response.headers.get('Content-Type') ?? '')
          ) {
            void response.body?.cancel().catch(() => undefined);
            return { timing: 'read' };
          }
          const reader = response.body.getReader();
          const decoder = new TextDecoder('utf-8', { fatal: true });
          let bytes = 0;
          let caption = '';
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > 3_000_000) {
              void reader.cancel().catch(() => undefined);
              return { timing: 'read' };
            }
            caption += decoder.decode(value, { stream: true });
          }
          caption += decoder.decode();
          const live = currentTrack();
          if (
            location.pathname.replace(/\/$/, '') !== '/watch/' + expectedId ||
            directory?.getVideoPlayerBySessionId?.(sessionId) !== player ||
            String(player.getMovieId?.()) !== expectedId ||
            !live ||
            trackId(live) !== track ||
            live.bcp47 !== selected?.bcp47 ||
            role(live) !== 'closedcaptions' ||
            live.isNoneTrack ||
            live.isImageBased ||
            live.isForcedNarrative ||
            document.getElementById(expectedId) !== title ||
            title?.querySelector(':scope > video') !== video ||
            video.seeking ||
            (!audioPreview &&
              (video.currentTime !== media ||
                !video.paused ||
                !captionGroup.isConnected ||
                group[0] !== captionGroup ||
                text(captionGroup) !== line))
          )
            return { timing: 'changed' };
          if (!selection || audioSelection().identity !== selection.identity)
            return { timing: 'audio-changed' };
          return {
            timing: 'sample',
            caption,
            line,
            media,
            player: clock,
            audio: selection.audio,
            audioSource: selection.audioSource,
          };
        } catch {
          return { timing: 'read' };
        }
      })();
    let nativeCues: NetflixInfo['nativeCues'] = 'unavailable';
    if (video && subtitles && (kind === 'cc' || kind === 'subtitles')) {
      const showing = Array.from(video.textTracks).filter(
        (track) =>
          track.mode === 'showing' &&
          track.language.toLowerCase() === subtitles.toLowerCase() &&
          track.kind === (kind === 'cc' ? 'captions' : 'subtitles'),
      );
      const cues = showing.length === 1 ? showing[0]?.cues : null;
      if (cues?.length && cues.length <= 12000) {
        const now = video.currentTime;
        nativeCues = Array.from(cues).some(
          (cue) => Number.isFinite(cue.startTime) && cue.startTime > now,
        )
          ? 'ahead'
          : 'none-ahead';
      }
    }
    return {
      audio: selection?.audio ?? null,
      audioSource: selection?.audioSource ?? 'unavailable',
      subtitles,
      kind,
      nativeCues,
      englishCC:
        Array.isArray(tracks) && tracks.length <= 256
          ? tracks.some(
              (track) =>
                track &&
                !track.isNoneTrack &&
                !track.isImageBased &&
                !track.isForcedNarrative &&
                role(track) === 'closedcaptions' &&
                /^en(?:-|$)/i.test(language(track.bcp47) ?? ''),
            )
          : null,
      textLayer:
        detailed &&
        !!title?.querySelector(
          ':scope > .player-timedtext > .player-timedtext-text-container span',
        ),
    };
  } catch {
    return null;
  }
}
