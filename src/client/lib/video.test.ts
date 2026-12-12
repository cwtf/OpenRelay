import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BufferSource, EncodedPacketSink, Input, MP4 } from 'mediabunny';
import {
  redditVideo,
  redditVideoId,
  streamsFromPlaylist,
  videoPlaybackUrl,
} from './video.ts';

// Trimmed from a real v.redd.it DASHPlaylist.mpd.
const cmaf = `<MPD><Period>
  <AdaptationSet contentType="video" id="1" maxHeight="1280" maxWidth="720">
    <Representation bandwidth="809826" codecs="avc1.4d401e" height="640" id="7" mimeType="video/mp4" width="360"><BaseURL>CMAF_360.mp4</BaseURL></Representation>
    <Representation bandwidth="2284192" codecs="avc1.4d401f" height="1280" id="9" mimeType="video/mp4" width="720"><BaseURL>CMAF_720.mp4</BaseURL></Representation>
  </AdaptationSet>
  <AdaptationSet contentType="audio" id="2">
    <Representation audioSamplingRate="48000" bandwidth="66036" codecs="mp4a.40.2" id="10" mimeType="audio/mp4"><BaseURL>CMAF_AUDIO_64.mp4</BaseURL></Representation>
    <Representation audioSamplingRate="48000" bandwidth="131118" codecs="mp4a.40.2" id="11" mimeType="audio/mp4"><BaseURL>CMAF_AUDIO_128.mp4</BaseURL></Representation>
  </AdaptationSet>
</Period></MPD>`;
const base = 'https://v.redd.it/t7qb6f1uez0i1/';

test('a v.redd.it DASH playlist gives an unsigned HLS master with sound, and the best file', () => {
  const streams = streamsFromPlaylist(cmaf, base);
  assert.equal(streams?.mp4, base + 'CMAF_720.mp4');
  assert.equal(streams?.audio, base + 'CMAF_AUDIO_128.mp4');
  assert.equal(
    streams?.master,
    [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,URI="${base}CMAF_AUDIO_128.m3u8"`,
      '#EXT-X-STREAM-INF:BANDWIDTH=940944,CODECS="avc1.4d401e,mp4a.40.2",RESOLUTION=360x640,AUDIO="audio"',
      base + 'CMAF_360.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2415310,CODECS="avc1.4d401f,mp4a.40.2",RESOLUTION=720x1280,AUDIO="audio"',
      base + 'CMAF_720.m3u8',
      '',
    ].join('\n'),
  );
});

test('a silent or older DASH playlist, and unusable ones', () => {
  const silent = cmaf.replace(/<AdaptationSet contentType="audio"[\s\S]*?<\/AdaptationSet>/, '');
  const master = streamsFromPlaylist(silent, base)!.master;
  assert.doesNotMatch(master, /AUDIO/);
  assert.match(master, /CODECS="avc1\.4d401f",RESOLUTION=720x1280\n/);
  // Older videos name their tracks by mimeType alone, without codecs.
  const older = `<MPD><Period><AdaptationSet><Representation bandwidth="1" mimeType="video/mp4"><BaseURL>DASH_480.mp4</BaseURL></Representation>
    <Representation bandwidth="2" mimeType="audio/mp4"><BaseURL>DASH_audio.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>`;
  const old = streamsFromPlaylist(older, base)!;
  assert.equal(old.mp4, base + 'DASH_480.mp4');
  assert.equal(old.audio, base + 'DASH_audio.mp4');
  assert.match(old.master, /URI="https:\/\/v\.redd\.it\/t7qb6f1uez0i1\/DASH_audio\.m3u8"/);
  assert.match(old.master, /#EXT-X-STREAM-INF:BANDWIDTH=3,AUDIO="audio"\n/);
  // Only plain file names in the video's own folder.
  assert.equal(streamsFromPlaylist(cmaf.replaceAll(/CMAF_\d+\.mp4/g, '../x.mp4'), base), null);
  assert.equal(streamsFromPlaylist('<Error><Code>AccessDenied</Code></Error>', base), null);
  assert.equal(streamsFromPlaylist('', base), null);
});

test('saving uses the DASH video when Reddit supplies a stale or unmergeable fallback', async (t) => {
  const fixture = (file: string) =>
    readFileSync(new URL(`../../../tools/fixtures/video/${file}`, import.meta.url));
  const track = (id: number, parts: number) => Buffer.concat([
    fixture(`init_${id}.mp4`),
    ...Array.from({ length: parts }, (_, i) => fixture(`part_${id}_${i}.m4s`)),
  ]);
  const audioTrack = track(1, 4);
  const audioPackets = async (data: Uint8Array) => {
    const input = new Input({ source: new BufferSource(data), formats: [MP4] });
    try {
      const audio = await input.getPrimaryAudioTrack();
      assert.ok(audio);
      const packets = [];
      for await (const packet of new EncodedPacketSink(audio).packets()) {
        packets.push({
          data: Buffer.from(packet.data),
          timestamp: Math.round(packet.timestamp * 44100),
        });
      }
      return packets;
    } finally {
      input.dispose();
    }
  };
  const expectedAudio = await audioPackets(audioTrack);
  assert.ok(expectedAudio.length);
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const file = url.slice(base.length);
    requested.push(file);
    switch (file) {
      case 'DASHPlaylist.mpd': return new Response(cmaf);
      case 'CMAF_720.mp4': return new Response(track(0, 3));
      case 'CMAF_AUDIO_128.mp4': return new Response(audioTrack);
      case 'fallback.mp4': return new Response('Invalid video response');
      default: return new Response(null, { status: 403 });
    }
  });

  for (const file of ['DASH_360.mp4?source=fallback', 'fallback.mp4', 'HLSPlaylist.m3u8?a=1']) {
    requested.length = 0;
    const saved = await redditVideo(base + file);
    assert.equal(saved?.silent, false);
    assert.deepEqual(await audioPackets(saved.data), expectedAudio);
    const bytes = Buffer.from(saved.data);
    const boxes = [];
    for (let offset = 0; offset < bytes.length;) {
      const size = bytes.readUInt32BE(offset);
      assert.ok(size >= 8 && offset + size <= bytes.length);
      boxes.push(bytes.toString('ascii', offset + 4, offset + 8));
      offset += size;
    }
    assert.deepEqual(boxes, ['ftyp', 'moov', 'mdat'], 'saved MP4 is not fragmented');
    assert.equal(requested.filter((name) => name === 'DASHPlaylist.mpd').length, 1);
    assert.ok(requested.includes('CMAF_720.mp4'));
  }
});

test('saving distinguishes a silent source from an unreadable manifest', async (t) => {
  const silent = cmaf.replace(/<AdaptationSet contentType="audio"[\s\S]*?<\/AdaptationSet>/, '');
  let manifest = silent;
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    new Response(url.endsWith('.mpd') ? manifest : new Uint8Array([1, 2, 3])));
  assert.equal((await redditVideo(base + 'CMAF_720.mp4'))?.silent, false);
  manifest = '<Error><Code>AccessDenied</Code></Error>';
  assert.equal((await redditVideo(base + 'CMAF_720.mp4'))?.silent, true);
});

test('the v.redd.it video a URL belongs to', () => {
  assert.equal(redditVideoId(base + 'HLSPlaylist.m3u8?a=1'), 't7qb6f1uez0i1');
  assert.equal(redditVideoId('https://cf.v.redd.it/abc123/CMAF_720.mp4'), 'abc123');
  // A comment's video, from its post's folder (as `media_metadata` gives it).
  assert.equal(
    redditVideoId('https://v.redd.it/link/1xsonjh/asset/we7w064fts0i1/HLSPlaylist.m3u8?f=sd&a=1'),
    'we7w064fts0i1',
  );
  assert.equal(redditVideoId('https://v.redd.it.example.com/abc/x.m3u8'), null);
  assert.equal(redditVideoId('blob:chrome-extension://reader/offline-video'), null);
  assert.equal(redditVideoId(undefined), null);
});

test('Reddit CDN playback uses the CORS-enabled host without changing signed URLs', () => {
  const path = 'd5nx6hcjgazh1/HLSPlaylist.m3u8?f=sd%2CsubsAll%2ChlsSpecOrder%2Cvp9&v=1&a=123%2Cabc%3D%3D';
  assert.equal(videoPlaybackUrl('https://cf.v.redd.it/' + path), 'https://v.redd.it/' + path);
  assert.equal(videoPlaybackUrl('https://CF.V.REDD.IT/id/CMAF_720.mp4'), 'https://v.redd.it/id/CMAF_720.mp4');
});

test('other hosts, lookalike URLs and offline videos keep their original URLs', () => {
  for (const url of [
    'https://v.redd.it/id/HLSPlaylist.m3u8?a=1',
    'https://example.com/video.m3u8',
    'https://cf.v.redd.it.example.com/video.m3u8',
    'https://cf.v.redd.it@example.com/video.m3u8',
    'https://example.com/?url=https://cf.v.redd.it/video.m3u8',
    'blob:chrome-extension://reader/offline-video',
  ]) assert.equal(videoPlaybackUrl(url), url);
});
