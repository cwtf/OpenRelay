import { muxAudioVideo } from './mp4.ts';

/**
 * Reddit's Cloudflare video host can omit CORS headers even on a successful
 * playlist response. HLS.js must read the playlist and its relative segments
 * across origins, so use the equivalent CORS-enabled host for playback.
 * Keep the path and signed query intact, and leave other media (including
 * offline blob URLs) alone.
 */
export const videoPlaybackUrl = (url: string): string =>
  url.replace(/^https:\/\/cf\.v\.redd\.it\//i, 'https://v.redd.it/');

// A video posted in a comment is served from its post's folder too
// (`v.redd.it/link/<post>/asset/<id>/`); its own (`v.redd.it/<id>/`) has the
// same files.
const REDDIT_VIDEO =
  /^https:\/\/(?:cf\.)?v\.redd\.it\/(?:link\/[a-z0-9]+\/asset\/)?([a-z0-9]+)\//i;

/** The v.redd.it video a stream or file URL belongs to. */
export const redditVideoId = (url: string | undefined): string | null =>
  (url && REDDIT_VIDEO.exec(url)?.[1]) || null;

/** Its DASH playlist, which v.redd.it serves unsigned and with CORS. */
export const redditDashUrl = (id: string): string =>
  `https://v.redd.it/${id}/DASHPlaylist.mpd`;

type Track = {
  name: string;
  bandwidth: number;
  codecs: string;
  width: number;
  height: number;
};

/**
 * A v.redd.it video's tracks, read from its DASH playlist (`base` is the
 * playlist's folder): the best video file, and an HLS master playlist that
 * names each track's own playlist.
 *
 * Reddit signs the HLS master playlist (`HLSPlaylist.m3u8?a=…`) and refuses
 * it without a valid signature, and a post read from Reddit's page HTML has
 * only that stream, no MP4. The per-track playlists (`CMAF_720.m3u8`) and
 * files need no signature, so this master plays the video with its sound
 * when the signed one is refused, and the file plays it without.
 */
export const streamsFromPlaylist = (
  mpd: string,
  base: string,
): { master: string; mp4: string; audio: string | null } | null => {
  const video: Track[] = [];
  const audio: Track[] = [];
  for (const set of mpd.match(/<AdaptationSet\b[\s\S]*?<\/AdaptationSet>/g) ??
    []) {
    const head = /<AdaptationSet\b[^>]*>/.exec(set)?.[0] ?? '';
    const kind = /\b(?:contentType|mimeType)="(audio|video)/.exec(head)?.[1];
    for (const rep of set.match(/<Representation\b[\s\S]*?<\/Representation>/g) ??
      []) {
      const attr = (name: string) =>
        new RegExp(`\\b${name}="([^"]*)"`).exec(rep)?.[1] ?? '';
      const name = /<BaseURL>\s*([^<\s]+)\s*<\/BaseURL>/.exec(rep)?.[1] ?? '';
      if (!/^[\w.-]+\.mp4$/.test(name)) continue;
      const track = {
        name,
        bandwidth: Number(attr('bandwidth')) || 0,
        codecs: /^[\w.,-]+$/.test(attr('codecs')) ? attr('codecs') : '',
        width: Number(attr('width')) || 0,
        height: Number(attr('height')) || 0,
      };
      const type = /^(audio|video)/.exec(attr('mimeType'))?.[1] ?? kind;
      if (type === 'audio') audio.push(track);
      else if (type === 'video') video.push(track);
    }
  }
  if (!video.length) return null;
  const best = <T extends Track>(list: T[]) =>
    list.reduce((a, b) => (b.bandwidth > a.bandwidth ? b : a));
  const sound = audio.length ? best(audio) : null;
  const playlist = (track: Track) => base + track.name.replace(/\.mp4$/, '.m3u8');
  const lines = ['#EXTM3U', '#EXT-X-VERSION:6'];
  if (sound)
    lines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,URI="${playlist(sound)}"`,
    );
  for (const track of [...video].sort((a, b) => a.bandwidth - b.bandwidth)) {
    const codecs = [track.codecs, sound?.codecs].filter(Boolean);
    lines.push(
      '#EXT-X-STREAM-INF:' +
        [
          `BANDWIDTH=${track.bandwidth + (sound?.bandwidth ?? 0) || 1}`,
          // Both or neither: a partial list would hide the other track.
          ...(track.codecs && (!sound || sound.codecs)
            ? [`CODECS="${codecs.join(',')}"`]
            : []),
          ...(track.width && track.height
            ? [`RESOLUTION=${track.width}x${track.height}`]
            : []),
          ...(sound ? ['AUDIO="audio"'] : []),
        ].join(','),
      playlist(track),
    );
  }
  return {
    master: lines.join('\n') + '\n',
    mp4: base + best(video).name,
    audio: sound && base + sound.name,
  };
};

const fetchBytes = async (url: string, max = Infinity): Promise<Uint8Array> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (Number(response.headers.get('content-length')) > max) throw new Error('Too large');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > max) throw new Error('Too large');
  return bytes;
};

/** Fetches a Reddit MP4 (or HLS source) and joins its separate audio for saving. */
export const redditVideo = async (
  url: string,
  max = Infinity,
): Promise<{ data: Uint8Array; name: string; silent: boolean } | null> => {
  const id = redditVideoId(url);
  if (!id) return null;
  const playlist = redditDashUrl(id);
  const base = new URL('.', playlist).href;
  const streams = await fetch(playlist)
    .then(async (response) => response.ok ? streamsFromPlaylist(await response.text(), base) : null)
    .catch(() => null);
  const direct = videoPlaybackUrl(url);
  const candidates = new Set(
    /\.m3u8$/i.test(new URL(direct).pathname)
      ? [streams?.mp4]
      : [direct, streams?.mp4],
  );
  const audioRequest = streams?.audio && fetchBytes(streams.audio).catch(() => null);
  const name = `${id}.mp4`;
  let fallback: Uint8Array | null = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const data = await fetchBytes(candidate, max).catch(() => null);
    if (!data) continue;
    const audio = await audioRequest;
    if (!audio) return { data, name, silent: streams?.audio !== null };
    try {
      return { data: await muxAudioVideo(data, audio), name, silent: false };
    } catch {
      // Reddit's fallback MP4 can differ from the fragmented video in the manifest.
      fallback ??= data;
    }
  }
  return fallback && { data: fallback, name, silent: true };
};
