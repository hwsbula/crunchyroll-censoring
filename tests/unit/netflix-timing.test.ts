import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timedLines, spokenInterval } from '../../src/integration/netflix/timed-cues.ts';
import { NetflixReview } from '../../src/integration/netflix/review.ts';
import { freshState } from '../../src/core/settings.ts';

void test('Netflix WebVTT word timing preserves formatting offsets and bounds partial phrases', async () => {
  const [cue] = await timedLines(
    'WEBVTT\n\n00:04.000 --> 00:08.000\nA <00:05.000><i>damn</i><00:06.000> line.',
  );
  assert.ok(cue);
  assert.equal(cue.text, 'A damn line.');
  assert.deepEqual(spokenInterval(cue, 2, 6), { start: 5, end: 6 });
  const partial = { ...cue, spans: cue.spans!.slice(1, 2) };
  assert.equal(spokenInterval(partial, 0, 6), partial);
  const [invalid] = await timedLines('WEBVTT\n\n00:04.000 --> 00:08.000\nA <00:09.000>damn line.');
  assert.ok(invalid);
  assert.equal(spokenInterval(invalid, 2, 6), invalid);
});

void test('Netflix Ignore follows a verified track across sessions and stays scoped to its title, rendition, cue and word', async () => {
  const base = {
    title: '123',
    identity: 'en-main-cc',
    audio: true,
    language: 'en',
    seekable: true,
    session: crypto.randomUUID(),
    lines: [
      { start: 1, end: 3, text: 'Damn, damn.' },
      { start: 5, end: 7, text: 'Damn, damn.' },
    ],
  };
  const state = freshState();
  const first = await NetflixReview.create(base);
  await first.update(state);
  state.exceptions = [first.rows[0]!.id];
  for (const [info, same] of [
    [{ ...base, session: crypto.randomUUID() }, true],
    [{ ...base, title: '456' }, false],
    [{ ...base, identity: 'en-description' }, false],
    [{ ...base, lines: base.lines.slice(1) }, false],
  ] as const) {
    const review = await NetflixReview.create(info);
    await review.update(state);
    assert.equal(review.rows.filter((row) => row.ignored).length, same ? 1 : 0);
    assert.equal(review.rows[0]!.ignored, same);
  }
});
