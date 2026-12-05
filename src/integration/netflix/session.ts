import { NETFLIX_AUTO, NETFLIX_CHECK_ACCESS, watchPage } from '../services.ts';
import type { SavedState } from '../../core/types.ts';
import { validNetflixAudioStatus, validNetflixStatus } from './status.ts';

export async function netflixSession(
  action: string,
  tabId: number,
  id: unknown,
  read: () => Promise<SavedState>,
  confirmed: unknown,
  automatic = false,
  resumeDocument?: string,
): Promise<string> {
  const tab = await chrome.tabs.get(tabId);
  const page = watchPage(tab.url);
  if (
    (!automatic && !resumeDocument && !tab.active) ||
    page?.service !== 'netflix' ||
    page.id !== id ||
    !(await chrome.permissions.contains(NETFLIX_CHECK_ACCESS))
  )
    throw new Error('Open the active Netflix title and allow Netflix access in Settings.');
  if (action === 'netflix:review-status') {
    const response: unknown = await chrome.tabs
      .sendMessage(tabId, { type: action }, { frameId: 0 })
      .catch(() => '');
    return typeof response === 'string' && response.length <= 200 ? response : '';
  }
  if (action === 'netflix:audio-status' || action === 'netflix:audio-stop') {
    const result: unknown = await chrome.tabs
      .sendMessage(
        tabId,
        { type: action === 'netflix:audio-status' ? 'netflix:audio-probe' : action },
        { frameId: 0 },
      )
      .catch(() => 'off');
    if (!validNetflixAudioStatus(result))
      throw new Error('Reopen the Netflix player and try again.');
    return result;
  }
  if (action === 'netflix:audio-start' || action === 'netflix:review') {
    if (action === 'netflix:audio-start' && confirmed !== true)
      throw new Error('Confirm that the captions match the spoken English dialogue.');
    const running: unknown = await chrome.tabs
      .sendMessage(tabId, { type: 'netflix:probe' }, { frameId: 0 })
      .catch(() => 'off');
    if (!validNetflixStatus(running) || running === 'off')
      await netflixSession('netflix:start', tabId, id, read, undefined);
    const result: unknown = await chrome.tabs.sendMessage(
      tabId,
      { type: action, id, confirmed },
      { frameId: 0 },
    );
    if (!validNetflixAudioStatus(result))
      throw new Error('The Netflix title changed during setup.');
    return result;
  }
  if (action === 'netflix:status' || action === 'netflix:stop') {
    const result: unknown = await chrome.tabs
      .sendMessage(
        tabId,
        { type: action === 'netflix:stop' ? 'netflix:dispose' : 'netflix:probe' },
        { frameId: 0 },
      )
      .catch(() => 'off');
    if (!validNetflixStatus(result)) throw new Error('Reopen the Netflix player and try again.');
    return result;
  }
  // Install inert listeners, then arm only the same document and watch title.
  const [frame] = await chrome.scripting.executeScript({
    target: resumeDocument ? { tabId, documentIds: [resumeDocument] } : { tabId, frameIds: [0] },
    files: ['netflix-filter.js'],
    world: 'ISOLATED',
  });
  if (!frame?.documentId) throw new Error('The Netflix player changed.');
  const target = { tabId, documentIds: [frame.documentId] };
  try {
    await chrome.scripting.executeScript({
      target,
      files: ['netflix-selection.js'],
      world: 'MAIN',
    });
    const state = await read();
    const current = await chrome.tabs.get(tabId);
    if (
      (!automatic && !resumeDocument && !current.active) ||
      watchPage(current.url)?.service !== 'netflix' ||
      watchPage(current.url)?.id !== id
    )
      throw new Error('The Netflix title changed.');
    const result: unknown = await chrome.tabs.sendMessage(
      tabId,
      { type: 'netflix:begin', id, revision: state.revision, state, automatic },
      { documentId: frame.documentId },
    );
    if (
      !validNetflixStatus(result) ||
      !(await chrome.permissions.contains(NETFLIX_CHECK_ACCESS)) ||
      (automatic && (await chrome.storage.local.get(NETFLIX_AUTO))[NETFLIX_AUTO] !== true)
    )
      throw new Error('The Netflix player or its permissions changed.');
    return result;
  } catch {
    await chrome.tabs
      .sendMessage(tabId, { type: 'netflix:dispose' }, { documentId: frame.documentId })
      .catch(() => undefined);
    throw new Error('Could not start subtitle filtering. Reopen the Netflix title and try again.');
  }
}
