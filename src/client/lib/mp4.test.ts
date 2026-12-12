import test from 'node:test';
import assert from 'node:assert/strict';
import { muxAudioVideo } from './mp4.ts';

test('muxing rejects inputs without a video or an audio track', async () => {
  const invalid = new TextEncoder().encode('not an MP4');
  await assert.rejects(muxAudioVideo(invalid, invalid));
});
