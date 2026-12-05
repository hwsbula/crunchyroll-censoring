import assert from 'node:assert/strict';
import test from 'node:test';
import { watchPage } from '../../src/integration/services.ts';
import { trustedContent } from '../../src/shared/protocol.ts';
void test('service routing binds title IDs to a single HTTPS watch origin', () => {
  assert.deepEqual(watchPage('https://www.netflix.com/watch/81234?trackId=1'), {
    service: 'netflix',
    id: '81234',
  });
  assert.deepEqual(watchPage('https://www.crunchyroll.com/en-us/watch/81234/title'), {
    service: 'crunchyroll',
    id: '81234',
  });
  for (const url of [
    undefined,
    'about:blank',
    'https://www.netflix.com/browse',
    'https://www.netflix.com/watch/123/extra',
    'https://www.netflix.com/watch/abc',
    'http://www.netflix.com/watch/123',
    'https://www.netflix.com.example.org/watch/123',
    'https://www.netflix.com:444/watch/123',
    'https://www.netflix.com@www.example.org/watch/123',
    'https://www.amazon.com/watch/123',
    'https://static.crunchyroll.com/vilos-v2/web/vilos/player.html',
  ])
    assert.equal(watchPage(url), null);
});
void test('Netflix watch access does not grant Crunchyroll frame registration privileges', () => {
  assert.equal(
    trustedContent(
      {
        id: 'abc',
        url: 'https://www.netflix.com/watch/81234',
        tab: { id: 1 },
        frameId: 0,
        documentId: 'document',
      },
      'abc',
    ),
    false,
  );
});
