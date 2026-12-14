# Aerial

**Live:** https://clavum-figendi.github.io/aerial/ · **Android APK:** https://github.com/clavum-figendi/aerial/releases/latest/download/app-debug.apk

A radio that listens along. Play any station and Aerial works out what is on air:

| On air | What Aerial does | Free default | Swap in |
| --- | --- | --- | --- |
| Music | Names the track; gathers album, year, label, tempo, ISRC, tags, artwork, 30 s preview, synced lyrics, artist background, and links on every platform | Stream metadata, then AudD keyless trial; MusicBrainz, Cover Art Archive, iTunes, Deezer, Odesli (Spotify, YouTube, Tidal, Bandcamp, SoundCloud…), LRCLIB, lyrics.ovh, Mixcloud, Wikidata/Wikipedia | AudD token, ACRCloud, your own recogniser; Last.fm, Discogs, Genius keys |
| Talk, news, podcasts | Live captions with speakers told apart; names the programme; finds it as a podcast with downloadable episodes | Whisper + WavLM speaker embeddings on-device (Transformers.js, WebGPU or WASM); station schedule markup, Apple Podcasts, fyyd | Any Whisper model, any OpenAI-compatible speech API (Groq, OpenAI, local), your own endpoint; Podcast Index; a language model |
| Foreign language | Transcribes and translates live | Whisper's own translation into English; for other languages the browser's built-in translator where present, then MyMemory, then a small on-device model | LibreTranslate, a language model, any Transformers.js translation model, your own endpoint |
| Noisy reception | Spectral noise reduction, switched on only when hiss/static is detected | Built in (audio worklet) | Strength, always/never |
| Adverts | Skips what the delay buffer allows, silences the rest | Ad-server markers in stream metadata, plus wording of the live transcript | A language model as judge; sensitivity; mute instead of skip |

Content detection (music / talk / noise) runs once a second with YAMNet on-device, or your own classifier.

The player's tape shows the last minute of the broadcast, coloured by what was heard. Aerial plays a few
seconds behind live (15 s by default) so adverts can be cut before you hear them and captions stay in step;
the same buffer gives pause, rewind and "go live".

Also in the box: a history of every song identified (Library), transcript export, a sleep timer, a
"not an advert" override, 30-second previews, favourites and recents, lock-screen controls, and stations
popular in your country as the starting list.

Search your Library by station, genre, artist or song. Aerial keeps up to 300 identified songs on this
device. Search covers the full history, including older songs below the first 60. While a station is
connecting, press the square stop button or Space to cancel tuning.

## Put it on GitHub Pages

1. Push this repository to GitHub.
2. Settings → Pages → Source: **GitHub Actions**.

`.github/workflows/pages.yml` publishes the `www/` folder on every push to `main`. There is no build step:
`www/` is plain HTML, CSS and ES modules, so any static host works (`npm run serve` locally).

## Android app

Push to `main` (or a `v*` tag) and `.github/workflows/android.yml` builds a debug-signed APK; download it from
the workflow run, or from the release for tags.

Locally (Node 24, JDK 21, Android SDK): `npm ci && npm run android:debug`, then install
`android/app/build/outputs/apk/debug/app-debug.apk`. For a Play Store build, add your signing config to
`android/app/build.gradle` and run `./gradlew bundleRelease`.

The app is the same web code in a Capacitor shell with two native additions (`android/app/src/main/java/…`):

- **RelayServer**: a loopback relay so every station and directory can be analysed (no CORS or http limits).
- **PlaybackService**: a foreground service that keeps playback alive in the background, with a notification.

## Limits worth knowing

- **Web only: some stations play in "basic mode".** A web page may only analyse audio from servers that
  allow it (CORS), and an https page cannot load plain-http streams. Those stations still play, with
  station-announced track info where readable, but without captions, noise reduction or ad skipping.
  The Icecast directory listing has the same restriction. Fix: deploy `proxy/cloudflare-worker.js`
  (free tier) and paste its address into Settings → Reaching stations. The Android app needs none of this.
- **Advert detection is heuristic.** Metadata markers are reliable where stations send them. Otherwise it
  depends on captions being on and on advert-like wording (phrase lists cover English, German, French,
  Spanish, Italian, Portuguese, Dutch). A language model in Settings makes it language-independent.
- **Skipping needs the delay to be built up.** With "play at once" the delay grows gradually (playback runs
  up to 3% slower until it is reached), so an advert soon after tuning in is silenced late. Choose "wait
  until the delay is filled" for full effect from the first break.
- **Programme identification** relies on what stations publish: stream metadata, schema.org schedule markup
  on their site, and podcast directories. There is no universal schedule API.
- **On-device models download on first use** (Whisper base ≈ 80 MB, speaker model ≈ 95 MB, YAMNet ≈ 4 MB plus
  runtimes) from the Hugging Face, jsDelivr and Google CDNs, then stay cached. Phones without WebGPU
  transcribe on the CPU; pick `whisper-tiny` or a hosted speech API if captions fall behind.
- **Free translation has a ceiling.** MyMemory's keyless allowance covers only a few minutes of continuous
  talk a day; when it runs out Aerial switches to an on-device model (a one-time download of about 80 MB
  per language pair). Chrome's built-in translator, where available, has no such limit.
- **Track info comes from three places**, tried in order: metadata inside the stream, the server's public
  status page (Icecast/SHOUTcast), then listen-and-match. HLS streams use their timed tags.
- **AudD without a token** is a small daily trial; Aerial turns recognition off for the station when it is
  refused and says so.

## What has and has not been run

Verified here: the unit tests (`npm test`: buffer, skip/mute, pause, denoiser, tap, metadata parsing, ad
logic, content tracking); the whole app in headless Chrome against a synthetic stream with every outside
service mocked (smart and basic mode, buffer fill, pause/resume, reconnect after a dropped stream,
translation fallback, advert skip and override); the relay server compiled and exercised as plain Java.

Not verified here (no network access to them from the build sandbox): real stations and the live third-party
APIs, real model downloads and inference, and the Android Gradle build. Expect to shake out details there;
the Bandcamp search endpoint and fyyd response fields in particular are written from documentation memory.

## Layout

```
www/                     the whole web app (deploy this folder)
  js/audio/              worklet (buffer, denoise, tap), engine, stream metadata
  js/smart/              classifier, ads, recognition, enrichment, speech, translation, programmes, pipeline
  js/ui/                 discover, library, settings, player, tape, onboarding
  js/directory.js        Radio Browser, Icecast directory, SomaFM, pasted addresses
android/                 Capacitor shell + relay + playback service
proxy/                   optional Cloudflare Worker relay for the web app
test/                    node --test
```

Custom endpoint contracts are described next to each field in Settings.