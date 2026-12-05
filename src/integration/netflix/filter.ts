import { activeTerms, parseState, record } from '../../core/settings.ts';
import { watchPage } from '../services.ts';
import {
  englishTrackQuery,
  disconnectSelection,
  netflixAudioCommand,
  netflixAudioReport,
  netflixTimedTrack,
  netflixMuted,
} from './selection.ts';
import { NetflixOverlay } from './overlay.ts';
import { validNetflixAudioStatus } from './status.ts';
import { NetflixReview } from './review.ts';
import { MediaSeeker } from '../../core/seeker.ts';
import type { SavedState } from '../../core/types.ts';
import type { NetflixAudioStatus, NetflixStatus } from './status.ts';

const scope = window as Window & { netflixCensorDispose?: () => void };
scope.netflixCensorDispose?.();
const overlay = new NetflixOverlay();
const audioToken = crypto.randomUUID();
let audioStatus: NetflixAudioStatus = 'off';
let state: SavedState | null = null;
let review: NetflixReview | null = null;
let building = 0;
let seeker: MediaSeeker | null = null;
let reviewError = '';
const media = (): HTMLVideoElement | null => root?.querySelector(':scope > video') ?? null;
const audioCommand = (action: string, data: Record<string, unknown> = {}): boolean => {
  return !document.dispatchEvent(
    new CustomEvent(netflixAudioCommand, {
      cancelable: true,
      detail: { token: audioToken, action, ...data },
    }),
  );
};
const receiveAudio = (event: Event): void => {
  if (!(event instanceof CustomEvent) || event.target !== document) return;
  const value: unknown = event.detail;
  if (
    !value ||
    typeof value !== 'object' ||
    !('token' in value) ||
    value.token !== audioToken ||
    !('status' in value) ||
    !validNetflixAudioStatus(value.status)
  )
    return;
  const changed = audioStatus !== value.status;
  audioStatus = value.status;
  if (changed && running) refresh();
};
document.addEventListener(netflixAudioReport, receiveAudio);

function clearReview(): void {
  building++;
  seeker?.cancel();
  seeker = null;
  review = null;
}
function aligned(current: NetflixReview): boolean {
  return (
    current.title === watchPage(location.href)?.id &&
    audioCommand('check', { session: current.session })
  );
}
function schedule(): void {
  const video = media();
  if (review?.audio && state && video)
    audioCommand('intervals', {
      session: review.session,
      intervals: review.intervals(state, video.duration),
    });
}
async function updateReview(current: NetflixReview): Promise<void> {
  if (!state || !(await current.update(state)) || current !== review) return;
  schedule();
  if (running) refresh();
}
function reviewFailure(): void {
  clearReview();
  reviewError = 'Timed matches are unavailable for this selection.';
  audioCommand('stop');
}
function trackReady(event: Event): void {
  if (
    !(event instanceof CustomEvent) ||
    event.target !== document ||
    event.detail?.token !== audioToken
  )
    return;
  clearReview();
  if (event.detail.clear) {
    if (event.detail.audio === true && event.detail.reason !== 'off') reviewError = '';
    if (event.detail.audio === false && event.detail.reason !== 'off')
      reviewError =
        'Timed matches unavailable. Check the selected English track and pause on a distinct caption line.';
    return;
  }
  if (!running || event.detail.title !== watchPage(location.href)?.id) return;
  const attempt = building;
  void NetflixReview.create(event.detail)
    .then(async (current) => {
      if (building !== attempt || !running) return;
      reviewError = '';
      review = current;
      await updateReview(current);
    })
    .catch(() => {
      if (building === attempt) reviewFailure();
    });
}
function markMuted(event: Event): void {
  if (
    event instanceof CustomEvent &&
    event.target === document &&
    event.detail?.token === audioToken &&
    review &&
    event.detail.session === review.session &&
    Array.isArray(event.detail.ids)
  )
    review.logMuted(event.detail.ids);
}
document.addEventListener(netflixTimedTrack, trackReady);
document.addEventListener(netflixMuted, markMuted);
let automatic = false;
let manualTitle = '';
let nextAutomaticTry = 0;
function scan(): void {
  refresh();
  if (
    !automatic ||
    !enabled ||
    !previousId ||
    previousId === manualTitle ||
    !root ||
    review ||
    !root.querySelector(':scope > .player-timedtext span') ||
    performance.now() < nextAutomaticTry
  )
    return;
  nextAutomaticTry =
    performance.now() + (audioCommand('automatic', { id: previousId }) ? 30000 : 1500);
}
let running = false;
let enabled = false;
let revision = -1;
let status: NetflixStatus = 'off';
let root: HTMLElement | null = null;
let previousId = '';
let previousLayer: Element | null = null;
let blockedLine: { layer: Element; text: string } | null = null;
let interval: ReturnType<typeof setInterval> | undefined;
const notice = document.createElement('div');
notice.style.cssText =
  'position:absolute;z-index:5;left:8px;top:8px;background:#181818;color:white;padding:4px 8px;border-radius:4px;font:12px/1.4 system-ui;pointer-events:none;';
function refresh(): void {
  if (!globalThis.chrome?.runtime?.id) {
    dispose();
    return;
  }
  const page = watchPage(location.href);
  const id = page?.service === 'netflix' ? page.id : '';
  const next = id ? document.getElementById(id) : null;
  const changed = root !== next || previousId !== id;
  if (changed) {
    reviewError = '';
    manualTitle = '';
    nextAutomaticTry = 0;
    overlay.restore();
    blockedLine = null;
    if (previousLayer && next?.contains(previousLayer))
      blockedLine = { layer: previousLayer, text: previousLayer.textContent };
    previousLayer = null;
  }
  previousId = id;
  root = next;
  if (!enabled || !root || root.querySelectorAll(':scope > video').length !== 1) {
    overlay.restore();
    notice.remove();
    status = !enabled ? 'disabled' : 'waiting';
    return;
  }
  if (notice.parentElement !== root) root.append(notice);
  const layer = root.querySelector(':scope > .player-timedtext');
  const eligible = !root.dispatchEvent(
    new Event(englishTrackQuery, { bubbles: true, cancelable: true }),
  );
  const video = root.querySelector<HTMLVideoElement>(':scope > video')!;
  const otherRenderer = Array.from(video.textTracks).some(
    (track) =>
      (track.kind === 'subtitles' || track.kind === 'captions') &&
      track.mode === 'showing' &&
      !!track.activeCues?.length,
  );
  if (otherRenderer || document.querySelectorAll('#' + CSS.escape(id)).length !== 1) {
    overlay.restore();
    status = 'unsupported';
  } else if (!eligible) {
    overlay.restore();
    // Selection metadata can update before Netflix repaints the previous language.
    blockedLine = layer ? { layer, text: layer.textContent } : null;
    status = 'language';
  } else if (
    blockedLine &&
    blockedLine.layer === layer &&
    layer?.textContent === blockedLine.text
  ) {
    status = 'waiting';
  } else {
    blockedLine = null;
    const current = review;
    status = overlay.apply(
      root,
      current && aligned(current) ? (text) => current.display(text, video.currentTime) : undefined,
    );
  }
  previousLayer = layer;
  const audioActive = audioStatus === 'active' || audioStatus === 'muted';
  const subtitleIssue =
    status === 'unsupported'
      ? 'Subtitle filtering unavailable for this layout'
      : status === 'language'
        ? 'Select English subtitles for text filtering'
        : '';
  const label =
    audioActive && !subtitleIssue
      ? ''
      : [
          audioActive
            ? 'Audio filtering active'
            : audioStatus === 'clock'
              ? 'Audio filtering paused while clocks differ'
              : 'Audio filtering unavailable',
          subtitleIssue ||
            (status === 'watching'
              ? 'Filtering English subtitles'
              : 'Waiting for English subtitles'),
        ].join(' · ');
  notice.hidden = !label;
  if (notice.textContent !== label) notice.textContent = label;
}
function originalLine(event: Event): void {
  if (
    !(event instanceof CustomEvent) ||
    !event.detail ||
    typeof event.detail !== 'object' ||
    !(event.target instanceof Element) ||
    !running ||
    !root ||
    !root.contains(event.target) ||
    !event.target.matches('.player-timedtext > .player-timedtext-text-container')
  )
    return;
  event.detail.line = overlay.originalLine(event.target);
}
document.addEventListener('crunchyroll-censoring:netflix-original-line', originalLine);
const observer = new MutationObserver((records) => {
  if (!running || !enabled) return;
  if (
    !root ||
    !root.isConnected ||
    root.id !== previousId ||
    records.some((r) => root!.contains(r.target))
  )
    refresh();
});
function dispose(): void {
  running = false;
  observer.disconnect();
  clearInterval(interval);
  overlay.restore();
  notice.remove();
  status = 'off';
  clearReview();
  audioCommand('stop');
  document.removeEventListener(netflixTimedTrack, trackReady);
  document.removeEventListener(netflixMuted, markMuted);
  document.removeEventListener('crunchyroll-censoring:netflix-original-line', originalLine);
  document.removeEventListener(netflixAudioReport, receiveAudio);
  document.dispatchEvent(new Event(disconnectSelection));
  if (globalThis.chrome?.runtime?.id) chrome.runtime.onMessage.removeListener(command);
  window.removeEventListener('pagehide', hide);
  delete scope.netflixCensorDispose;
}
function configure(message: Record<string, unknown>): void {
  if (!Number.isSafeInteger(message.revision) || Number(message.revision) < 0)
    throw new Error('Invalid settings revision.');
  if (Number(message.revision) < revision) return;
  state = parseState(message.state);
  revision = Number(message.revision);
  overlay.setTerms(activeTerms(state.settings));
  enabled = state.settings.enabled;
  if (!enabled) {
    clearReview();
    audioCommand('stop');
    reviewError = '';
  } else if (review) {
    const current = review;
    void updateReview(current).catch(() => {
      if (review === current) reviewFailure();
    });
  }
}
function command(
  value: unknown,
  sender: chrome.runtime.MessageSender,
  respond: (value: unknown) => void,
): boolean {
  if (
    sender.id !== chrome.runtime.id ||
    sender.tab ||
    sender.url !== chrome.runtime.getURL('background.js')
  )
    return false;
  try {
    const msg = record(value);
    if (msg.type === 'frame:probe') {
      const video = media();
      if (!review || !video || review.title !== watchPage(location.href)?.id)
        throw new Error('No verified caption track.');
      respond({ ok: true, data: review.snapshot(video, aligned(review), status, audioStatus) });
      return false;
    }
    if (msg.type === 'frame:command') {
      const action = record(msg.command);
      const current = review;
      const video = media();
      if (
        !current ||
        !video ||
        action.instance !== current.instance ||
        action.episode !== current.title ||
        action.version !== current.track ||
        !aligned(current)
      )
        throw new Error('Player changed.');
      if (action.action === 'timing' && current.audio && action.id === current.track) {
        current.correct(action.offset);
        schedule();
      } else {
        const row = current.rows.find((r) => r.id === action.id);
        if (!row) throw new Error('Match changed.');
        if (action.action === 'seek' && current.seekable && state) {
          const time = current.position(row);
          if (time < 0 || time >= video.duration) throw new Error('Outside the title.');
          seeker?.cancel();
          seeker = new MediaSeeker(video, (_media, target) => {
            if (!audioCommand('seek', { session: current.session, time: target }))
              throw new Error('Seek unavailable.');
          });
          void seeker.seek(Math.max(0, time - state.settings.beforeMs / 1000)).then(
            () => respond({ ok: review === current }),
            () => respond({ ok: false }),
          );
          return true;
        }
        if (action.action !== 'validate') throw new Error('Unsupported action.');
      }
      respond({ ok: true });
      return false;
    }
    if (msg.type === 'netflix:review-status') {
      respond(reviewError);
      return false;
    }
    if (msg.type === 'netflix:auto-off') {
      if (automatic) dispose();
    } else if (msg.type === 'netflix:dispose') dispose();
    else if (msg.type === 'netflix:begin') {
      const page = watchPage(location.href);
      if (page?.service !== 'netflix' || page.id !== msg.id) throw new Error('Title changed.');
      automatic = msg.automatic === true;
      configure(msg);
      void chrome.runtime.sendMessage({ type: 'player:register' }).catch(() => undefined);
      if (!running) {
        running = true;
        observer.observe(document, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['id', 'class'],
        });
        // Picks up player metadata and same-document navigation without a DOM event.
        interval = setInterval(scan, 300);
      }
      refresh();
    } else if (msg.type === 'netflix:preferences') {
      // A save can reach this document before the initial settings read returns.
      configure(msg);
      if (running) refresh();
    } else if (msg.type === 'netflix:audio-start' || msg.type === 'netflix:review') {
      const page = watchPage(location.href);
      if (
        !running ||
        !state?.settings.enabled ||
        (msg.type === 'netflix:audio-start' && msg.confirmed !== true) ||
        page?.service !== 'netflix' ||
        page.id !== msg.id
      )
        throw new Error('Audio setup changed.');
      manualTitle = previousId;
      reviewError = 'Checking the current caption line and its timing…';
      audioCommand(msg.type === 'netflix:review' ? 'review' : 'start', {
        id: msg.id,
        confirmed: msg.confirmed,
      });
      respond(audioStatus);
      return false;
    } else if (msg.type === 'netflix:audio-stop' || msg.type === 'netflix:audio-probe') {
      if (msg.type === 'netflix:audio-stop') {
        manualTitle = previousId;
        audioCommand('stop');
        reviewError = '';
      }
      respond(audioStatus);
      return false;
    } else if (msg.type !== 'netflix:probe') return false;
    respond(status);
  } catch {
    respond(null);
  }
  return false;
}
scope.netflixCensorDispose = dispose;
chrome.runtime.onMessage.addListener(command);
function hide(event: PageTransitionEvent): void {
  const resume = event.persisted && running;
  const wasAutomatic = automatic;
  dispose();
  if (resume)
    window.addEventListener(
      'pageshow',
      () => {
        if (!chrome.runtime?.id) return;
        void chrome.runtime
          .sendMessage({ type: 'netflix:resume', automatic: wasAutomatic })
          .catch(() => undefined);
      },
      { once: true },
    );
}
window.addEventListener('pagehide', hide);
