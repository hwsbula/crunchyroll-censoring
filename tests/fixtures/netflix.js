// Synthetic Netflix session directory. Includes a separate preview for a different title.
const selected = { bcp47: 'en-US', rawTrackType: 'SUBTITLES' };
const tracks = [selected, { bcp47: 'en-GB', rawTrackType: 'CLOSEDCAPTIONS' }];
const playing = {
  getMovieId: () => 123,
  getTimedTextTrack: () => selected,
  getTimedTextTrackList: () => tracks,
};
const directory = {
  getAllPlayerSessionIds: () => ['preview', 'playing'],
  getVideoPlayerBySessionId: (id) => (id === 'playing' ? playing : { getMovieId: () => 234 }),
};
window.netflix = {
  appContext: { state: { playerApp: { getAPI: () => ({ videoPlayer: directory }) } } },
};
document.addEventListener('fixture-japanese', () => {
  directory.getAllPlayerSessionIds = () => ['playing'];
  const video = document.querySelector('video');
  Object.defineProperty(video, 'audioTracks', { value: [{ enabled: true, language: 'ja' }] });
  const track = video.addTextTrack('subtitles', 'English', 'en-US');
  track.addCue(new VTTCue(90, 92, 'Synthetic cue'));
  track.mode = 'showing';
  tracks.pop();
});
document.addEventListener('fixture-off', () => {
  playing.getTimedTextTrack = () => ({ isNoneTrack: true });
});
document.addEventListener('fixture-image', () => {
  playing.getTimedTextTrack = () => ({ bcp47: 'en', isImageBased: true });
});
document.addEventListener('fixture-forced', () => {
  playing.getTimedTextTrack = () => ({ bcp47: 'en', isForcedNarrative: true });
});
document.addEventListener('fixture-ambiguous', () => {
  directory.getAllPlayerSessionIds = () => ['one', 'two'];
  directory.getVideoPlayerBySessionId = () => playing;
});
document.addEventListener('fixture-spanish', () => {
  playing.getTimedTextTrack = () => ({ bcp47: 'es-419', rawTrackType: 'SUBTITLES' });
});
document.addEventListener('fixture-english-cc', () => {
  playing.getTimedTextTrack = () => ({ bcp47: 'en', rawTrackType: 'CLOSEDCAPTIONS' });
});
document.addEventListener('fixture-next-title', () => {
  playing.getMovieId = () => 456;
  history.pushState({}, '', '/watch/456');
  document.getElementById('123').id = '456';
});

document.addEventListener('fixture-timing', () => {
  const app = window.netflix.appContext.state.playerApp;
  const cc = { bcp47: 'en', rawTrackType: 'CLOSEDCAPTIONS', trackId: 'selected-cc' };
  playing.getTimedTextTrack = () => cc;
  playing.getCurrentTime = () => 19125;
  app.getState = () => ({
    videoPlayer: {
      cadmiumPlayerRepository: {
        playersById: {
          preview: {
            type: 'timedtext',
            trackId: 'selected-cc',
            urls: [{ url: 'https://caption-fixture.nflxvideo.net/stale' }],
          },
          playing: {
            text: {
              type: 'timedtext',
              trackId: 'selected-cc',
              urls: [{ url: 'https://caption-fixture.nflxvideo.net/selected' }],
            },
          },
        },
      },
    },
  });
  Object.defineProperty(document.querySelector('video'), 'currentTime', {
    configurable: true,
    value: 1.125,
  });
});

document.addEventListener('fixture-profile-timing', () => {
  document.dispatchEvent(new Event('fixture-timing'));
  const app = window.netflix.appContext.state.playerApp;
  delete app.getState;
  playing.getTimedTextTrack = () => ({
    id: 'selected-cc',
    bcp47: 'en',
    rawTrackType: 'CLOSEDCAPTIONS',
  });
  playing.resolved = [
    {
      trackId: 'selected-cc',
      profile: 'imsc1.1',
      urls: [
        { url: 'https://caption-fixture.nflxvideo.net/mirror' },
        { url: 'https://caption-fixture.nflxvideo.net/requested?signature=fixture' },
      ],
    },
    {
      trackId: 'selected-cc',
      profile: 'webvtt-lssdh-ios8',
      urls: [{ url: 'https://caption-fixture.nflxvideo.net/other' }],
    },
    {
      trackId: 'unselected',
      profile: 'imsc1.1',
      urls: [{ url: 'https://caption-fixture.nflxvideo.net/unselected' }],
    },
    {
      trackId: 'selected-cc',
      profile: 'video-profile',
      urls: [{ url: 'https://caption-fixture.nflxvideo.net/video' }],
    },
  ];
});
document.addEventListener('fixture-profile-unavailable', () => {
  playing.resolved = [];
});
document.addEventListener('fixture-profile-untrusted', () => {
  playing.resolved = [
    {
      trackId: 'selected-cc',
      profile: 'imsc1.1',
      urls: [{ url: 'https://nflxvideo.net.example.com/foreign' }],
    },
  ];
});

document.addEventListener('fixture-selected-english-audio', () => {
  playing.getAudioTrack = () => ({ trackId: 'audio-main', bcp47: 'en-GB', displayName: 'English' });
});
document.addEventListener('fixture-selected-english-description', () => {
  playing.getAudioTrack = () => ({
    trackId: 'audio-description',
    bcp47: 'en-GB',
    trackType: 'ASSISTIVE',
  });
});
document.addEventListener('fixture-selected-japanese-audio', () => {
  playing.getAudioTrack = () => ({ trackId: 'audio-japanese', displayName: 'Japanese [Original]' });
});

document.addEventListener('fixture-audio-playback', () => {
  document.dispatchEvent(new Event('fixture-timing'));
  document.dispatchEvent(new Event('fixture-selected-english-audio'));
  const video = document.querySelector('video');
  delete video.currentTime;
  playing.seek = (ms) => {
    video.dataset.sdkSeek = String(ms);
    video.currentTime = ms / 1000;
  };
  const cc = playing.getTimedTextTrack();
  playing.getTimedTextTrackList = () => [cc];
  document.addEventListener('fixture-paired', () => {
    cc.audioTrackId = 'audio-main';
  });
  document.addEventListener('fixture-translation', () => {
    document.dispatchEvent(new Event('fixture-selected-japanese-audio'));
    const subtitle = { ...cc, rawTrackType: 'SUBTITLES' };
    playing.getTimedTextTrack = () => subtitle;
    playing.getTimedTextTrackList = () => [subtitle];
  });
  document.addEventListener('fixture-ad', () => {
    playing.isPlayingAd = () => true;
  });
  let drift = 0;
  playing.getCurrentTime = () => (video.currentTime + drift) * 1000;
  document.addEventListener('fixture-different-clock', () => {
    drift = 10;
  });
  document.addEventListener('fixture-aligned-clock', () => {
    drift = 0;
  });
  const samples = new Int16Array(8_000 * 15);
  for (let i = 0; i < samples.length; i++) samples[i] = 500 * Math.sin((i * Math.PI * 440) / 8000);
  const header = new DataView(new ArrayBuffer(44));
  for (const [offset, value] of [
    [0, 'RIFF'],
    [8, 'WAVEfmt '],
    [36, 'data'],
  ])
    Array.from(value).forEach((letter, i) => header.setUint8(offset + i, letter.charCodeAt(0)));
  header.setUint32(4, 36 + samples.byteLength, true);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 8000, true);
  header.setUint32(28, 16000, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(40, samples.byteLength, true);
  video.src = URL.createObjectURL(new Blob([header, samples], { type: 'audio/wav' }));
});
