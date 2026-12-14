# Aerial

**Live:** https://clavum-figendi.github.io/aerial/ · **Android APK:** https://github.com/clavum-figendi/aerial/releases/latest/download/app-debug.apk

A radio that listens along. Play any station and Aerial works out what is on air:

| On air | What Aerial does | Free default | Swap in |
| --- | --- | --- | --- |
| Music | Names the track; gathers album, year, label, tempo, ISRC, tags, artwork, 30 s preview, synced lyrics, artist background, and links on every platform | Stream metadata, SomaFM song feed, then AudD keyless trial; MusicBrainz, Cover Art Archive, iTunes, Deezer, Odesli (Spotify, YouTube, Tidal, Bandcamp, SoundCloud…), LRCLIB, lyrics.ovh, Mixcloud, Wikidata/Wikipedia | AudD token, ACRCloud, your own recogniser; Last.fm, Discogs, Genius keys |
| Talk, news, podcasts | Live captions with speakers told apart; names the programme; finds it as a podcast with downloadable episodes | Whisper + optional WavLM speaker embeddings on-device (Transformers.js, WebGPU or WASM); station schedule markup, Apple Podcasts, fyyd | Any Whisper model, any OpenAI-compatible speech API (Groq, OpenAI, local), your own endpoint; Podcast Index; a language model |
| Foreign language | Transcribes and translates live | Whisper's own translation into English; for other languages the browser's built-in translator where present, then MyMemory, then a small on-device model | LibreTranslate, a language model, any Transformers.js translation model, your own endpoint |
| Noisy reception | Spectral noise reduction, switched on only when hiss/static is detected | Built in (audio worklet) | Strength, always/never |
| Adverts | Skips what the delay buffer allows, silences the rest | Ad-server markers in stream metadata, plus wording of the live transcript | A language model as judge; sensitivity; mute instead of skip |

Content detection runs once a second using YAMNet, a download-free estimate or your own classifier.

The player's tape shows the last minute of the broadcast, coloured by what was heard. Aerial plays a few
seconds behind live (15 s by default) so adverts can be cut before you hear them and captions stay in step;
the same buffer gives pause, rewind and "go live".

Also in the box: a history of every song identified (Library), transcript export, a sleep timer, a
"not an advert" override, 30-second previews, favourites and recents, lock-screen controls, and stations
popular in your country as the starting list.

Search your Library by station, genre, artist or song. Aerial keeps up to 300 identified songs on this
device. Search covers the full history, including older songs below the first 60. While a station is
connecting, press the square stop button or Space to cancel tuning.

## Choose a setup

Start without a key. On first run Aerial recommends a profile from browser hints about CPU threads,
memory, mobile hardware, WebGPU and data saving. Existing settings take precedence. In **Settings →
Local performance**, choose any profile or change individual options below it. Profiles leave service
choices, API keys and the captions switch alone.

| Profile | When recommended | Local captions | Song details | Noise filter |
| --- | --- | --- | --- | --- |
| Data saver | Data saving or a reported 2G connection | Tiny if enabled | Titles only | 512 samples |
| Fast | Up to 4 threads, up to 4 GB reported memory or unknown thread count | Tiny | Catalogues and lyrics | 512 samples |
| Balanced | Most other devices | Base | All sources | 1,024 samples |
| Quality | Desktop with WebGPU exposed, at least 12 threads and 8 GB reported memory | Small with speaker labels | All sources | 2,048 samples |

On a fresh Data saver setup, captions and fingerprinting start off and content detection uses signal
changes and pauses. This avoids model downloads until you opt in. Other fresh setups use YAMNet and
can try AudD when metadata is missing. Hardware hints are approximate. Try Fast if captions lag.

### Models and services

- **Captions and speakers** offers Whisper Tiny, Base, Small, Medium and Large V3 Turbo, plus custom
  multilingual Transformers.js models. Medium and Turbo are manual choices. Shorter caption blocks
  reduce delay but make more requests. Choose WavLM Base or Base Plus for local speaker labels.
  Gemini Transcribe labels speakers within each clip, so numbers may change across clips.
- **Translation** can use the browser, MyMemory, LibreTranslate, the selected text model, or a local
  model. Opus-MT uses language pairs. M2M100 covers many pairs with one download. NLLB 600M uses
  language and script codes and is for noncommercial use. Whisper can translate to English except
  with Turbo. Explicit Whisper uses local text translation as a fallback.
- **Language model** starts off. Station metadata, schedules and advert wording still work.
  Enable an installed browser Prompt API model, local Ollama with Qwen3, or a hosted model.
  You can turn advert and programme checks on or off independently. For translation, select
  Language model under Translation. An Ollama or local Whisper server must already be running
  with the selected model and allow requests from the web app.
- **Music and podcasts** can use only announced titles, quick song lookups or all catalogues.
  Choose Apple Podcasts, fyyd, all directories, or skip podcast search. Podcast Index needs a key.

### Optional hosted AI

Choose a preset, then use **Add key** to reach the provider link. A single key per provider works across
its selected tasks. Keys are stored in local browser storage. Named speech and text presets contact the
provider directly. Browser access and regional availability vary. Check current quotas and billing
before using a paid account for continuous radio.

| Service | Speech | Text |
| --- | --- | --- |
| [Groq free plan](https://console.groq.com/docs/rate-limits) | Whisper Large V3 Turbo or Large V3 | GPT-OSS 20B or 120B |
| [Gemini free tier](https://ai.google.dev/gemini-api/docs/pricing) | Gemini Transcribe 1 | 3.5 Flash-Lite or 3.6 Flash |
| [OpenRouter free models](https://openrouter.ai/openrouter/free) | — | Automatically selected free model |
| OpenAI, paid | Whisper-1 | GPT-4.1 mini |

Remote transcription sends audio clips. Hosted text tasks send transcript excerpts and programme
identification includes station details. Automatic translation can send text to MyMemory. To keep
speech and song samples local, select local Whisper, on-device translation, built-in advert rules,
a local detector and station titles only for song recognition. Catalogue and podcast searches can
still send titles to directories.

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
  talk a day; automatic mode then tries the selected local model. Some Opus-MT language pairs
  are unavailable. Chrome's built-in translator, where available, has no such limit.
- **Track info** can come from the SomaFM feed, metadata inside the stream, the server's public
  status page (Icecast/SHOUTcast), then listen-and-match. HLS streams use their timed tags.
- **AudD without a token** is a small daily trial; Aerial turns recognition off for the station when it is
  refused and says so.

## Verification

Run `npm test` with Node 24. The suite covers audio processing, playback, metadata, advert rules,
offline caching, device recommendations and provider request and response formats with fixtures.
The tests require no keys. Chromium smoke checks also exercised real Whisper Tiny, WavLM Base,
Opus-MT English to French and YAMNet inference on CPU. Hosted presets still need live account
verification. Device profiles are heuristics, and model performance varies with hardware.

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