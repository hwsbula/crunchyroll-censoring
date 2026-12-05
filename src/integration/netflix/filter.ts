import { activeTerms, parseSettings, record } from '../../core/settings.ts';
import { watchPage } from '../services.ts';
import {
  englishTrackQuery,
  disconnectSelection,
  netflixAudioCommand,
  netflixAudioReport,
} from './selection.ts';
import { NetflixOverlay } from './overlay.ts';
import { validNetflixAudioStatus } from './status.ts';
import type { Settings } from '../../core/types.ts';
import type { NetflixAudioStatus, NetflixStatus } from './status.ts';

const scope = window as Window & { netflixCensorDispose?: () => void };
scope.netflixCensorDispose?.();
const overlay = new NetflixOverlay();
const audioToken = crypto.randomUUID();
let audioStatus: NetflixAudioStatus = 'off';
let audioSettings: Settings | null = null;
const audioCommand = (action: string, data: Record<string, unknown> = {}): void => {
  document.dispatchEvent(
    new CustomEvent(netflixAudioCommand, {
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
notice.textContent = 'Audio filtering unavailable · Netflix subtitle preview';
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
    status = overlay.apply(root);
  }
  previousLayer = layer;
  const label =
    audioStatus === 'active' || audioStatus === 'muted'
      ? status === 'unsupported'
        ? 'Audio filtering active · Subtitle filtering unavailable for this layout'
        : ''
      : 'Audio filtering unavailable · Netflix subtitle preview';
  notice.hidden = !label;
  if (notice.textContent !== label) notice.textContent = label;
}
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
  audioCommand('stop');
  document.removeEventListener(netflixAudioReport, receiveAudio);
  document.dispatchEvent(new Event(disconnectSelection));
  if (globalThis.chrome?.runtime?.id) chrome.runtime.onMessage.removeListener(command);
  window.removeEventListener('pagehide', dispose);
  delete scope.netflixCensorDispose;
}
function configure(message: Record<string, unknown>): void {
  if (!Number.isSafeInteger(message.revision) || Number(message.revision) < 0)
    throw new Error('Invalid settings revision.');
  if (Number(message.revision) < revision) return;
  const settings = parseSettings(message.settings);
  revision = Number(message.revision);
  overlay.setTerms(activeTerms(settings));
  enabled = settings.enabled;
  audioSettings = settings;
  if (audioStatus !== 'off') audioCommand('preferences', { settings });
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
    if (msg.type === 'netflix:dispose') dispose();
    else if (msg.type === 'netflix:begin') {
      const page = watchPage(location.href);
      if (page?.service !== 'netflix' || page.id !== msg.id) throw new Error('Title changed.');
      configure(msg);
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
        interval = setInterval(refresh, 300);
      }
      refresh();
    } else if (msg.type === 'netflix:preferences') {
      // A save can reach this document before the initial settings read returns.
      configure(msg);
      if (running) refresh();
    } else if (msg.type === 'netflix:audio-start') {
      const page = watchPage(location.href);
      if (
        !running ||
        !audioSettings?.enabled ||
        msg.confirmed !== true ||
        page?.service !== 'netflix' ||
        page.id !== msg.id
      )
        throw new Error('Audio setup changed.');
      audioCommand('start', { id: msg.id, confirmed: true, settings: audioSettings });
      respond(audioStatus);
      return false;
    } else if (msg.type === 'netflix:audio-stop' || msg.type === 'netflix:audio-probe') {
      if (msg.type === 'netflix:audio-stop') audioCommand('stop');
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
window.addEventListener('pagehide', dispose);
