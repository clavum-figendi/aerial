// Audio fingerprint recognition for stations that do not announce what they play.
// Each provider takes ~10 s of 16 kHz mono WAV and resolves { artist, title, … } or null.

import { settings } from '../core/store.js';
import { xfetch } from '../core/net.js';
import { encodeWav } from '../core/util.js';

const seconds = (timecode) => String(timecode ?? '').split(':').reduce((total, part) => total * 60 + Number(part), 0) || 0;

async function post(url, form) {
  const response = await xfetch(url, { method: 'POST', body: form, timeout: 25000 });
  if (!response.ok) throw new Error(`Recognition service answered ${response.status}`);
  return response.json();
}

const providers = {
  async audd(wav) {
    const form = new FormData();
    form.append('file', wav, 'sample.wav');
    form.append('return', 'apple_music,spotify,deezer,musicbrainz');
    if (settings.auddToken) form.append('api_token', settings.auddToken);
    const data = await post('https://api.audd.io/', form);
    if (data.status !== 'success') throw new Error(data.error?.error_message ?? 'AudD rejected the request');
    const r = data.result;
    return r && {
      artist: r.artist, title: r.title, album: r.album, label: r.label, year: r.release_date?.slice(0, 4),
      offsetSec: seconds(r.timecode),
      links: [
        r.song_link && { id: 'songlink', url: r.song_link },
        r.spotify?.external_urls?.spotify && { id: 'spotify', url: r.spotify.external_urls.spotify },
        r.apple_music?.url && { id: 'appleMusic', url: r.apple_music.url },
        r.deezer?.link && { id: 'deezer', url: r.deezer.link },
      ].filter(Boolean),
    };
  },

  async acrcloud(wav) {
    const { acrHost, acrKey, acrSecret } = settings;
    const timestamp = Math.floor(Date.now() / 1000);
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(acrSecret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const signed = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(['POST', '/v1/identify', acrKey, 'audio', '1', timestamp].join('\n')));
    const form = new FormData();
    form.append('sample', wav, 'sample.wav');
    form.append('sample_bytes', wav.size);
    form.append('access_key', acrKey);
    form.append('data_type', 'audio');
    form.append('signature_version', '1');
    form.append('signature', btoa(String.fromCharCode(...new Uint8Array(signed))));
    form.append('timestamp', timestamp);
    const data = await post(`https://${acrHost.replace(/^https?:\/\/|\/+$/g, '')}/v1/identify`, form);
    if (data.status.code === 1001) return null; // no result
    if (data.status.code !== 0) throw new Error(data.status.msg);
    const m = data.metadata.music?.[0];
    const ext = m?.external_metadata ?? {};
    return m && {
      artist: m.artists?.map((a) => a.name).join(', '), title: m.title, album: m.album?.name, label: m.label,
      year: m.release_date?.slice(0, 4), isrc: m.external_ids?.isrc, offsetSec: (m.play_offset_ms ?? 0) / 1000,
      links: [
        ext.spotify?.track?.id && { id: 'spotify', url: `https://open.spotify.com/track/${ext.spotify.track.id}` },
        ext.deezer?.track?.id && { id: 'deezer', url: `https://www.deezer.com/track/${ext.deezer.track.id}` },
        ext.youtube?.vid && { id: 'youtube', url: `https://www.youtube.com/watch?v=${ext.youtube.vid}` },
      ].filter(Boolean),
    };
  },

  /** POSTs multipart `file`; expects JSON { artist, title, album?, year?, isrc?, offsetSec? } or null. */
  async custom(wav) {
    const form = new FormData();
    form.append('file', wav, 'sample.wav');
    return post(settings.recognizerUrl, form);
  },
};

export const recognizerEnabled = () => settings.recognizer !== 'off';

export async function recognize(pcm) {
  const result = await providers[settings.recognizer](encodeWav(pcm, 16000));
  return result?.title ? result : null;
}
