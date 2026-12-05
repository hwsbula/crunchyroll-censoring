import { installNetflixAudioPreview } from './audio-preview.ts';
import { inspectNetflixTitle } from './inspect.ts';
import { disconnectSelection, englishTrackQuery } from './selection.ts';
import { english } from '../../core/settings.ts';

document.dispatchEvent(new Event(disconnectSelection));
installNetflixAudioPreview();
const listen = (event: Event): void => {
  if (!(event.target instanceof HTMLElement) || !/^[1-9]\d{0,15}$/.test(event.target.id)) return;
  const report = inspectNetflixTitle(event.target.id, false);
  if (report && english(report.subtitles) && (report.kind === 'cc' || report.kind === 'subtitles'))
    event.preventDefault();
};
document.addEventListener(englishTrackQuery, listen);
document.addEventListener(
  disconnectSelection,
  () => document.removeEventListener(englishTrackQuery, listen),
  { once: true },
);
