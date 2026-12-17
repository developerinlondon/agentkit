---
name: video-production
description: Produce short-form video end to end — reference-image hygiene, model selection and cost gating, motion transfer and lipsync, provider traps, multi-pass assembly, audio stems and voice checks, timeline editing, and size-capped publishing. Use whenever cutting, stitching, dubbing, re-voicing, recreating or publishing a clip (TikTok/Reels/Shorts), or when a video needs to be inspected, verified or shipped to a URL.
---

# video-production

Turning a source clip into a finished video that ships. Two layers, kept apart on
purpose:

- **Judgement** — which model, which references, when to spend credits: this file.
- **Mechanics** — the ffmpeg work that must be byte-identical every time:
  `scripts/videokit.py` in this skill. Never retype these commands.

Run `python3 scripts/videokit.py --help` for the exact interface. It needs
`ffmpeg` and `ffprobe` on PATH and nothing else.

## The four rules that prevent wasted money and wrong claims

1. **Show the references before spending.** A wrong reference costs a full
   render. Put the images in front of the user and get a yes first.
2. **Measure, never assert.** Duration, size, loudness, pitch, whether the host
   really serves the file — all measured. "The audio has no male voice" is a
   claim you earn with `videokit pitch`, not something you hear in your head.
3. **Price it before firing.** Read the model's cost for the exact resolution and
   duration, quote it with the balance, and state the config you are about to
   run. If a figure is estimated, say "estimate".
4. **Publish only what a host will serve.** Static hosts cap uploads (~25 MiB on
   Cloudflare Pages) and answer a missing file with a 200 HTML page. Size-cap
   with `videokit preview`, then confirm with a range request returning 206 and
   a matching `content-length`. A 200 is not proof of a video.

## Reference images

- Plain seamless background, full body, **shoes on the feet**, outfit matching
  the brief. A busy background or bare feet becomes a contradiction the model
  resolves in the wrong direction.
- One image per person, front and three-quarter, same look.
- Upload and **register** references with the provider; a bare URL that the
  tool's metadata check cannot see is silently ignored.
- If a look changes mid-session (glasses, trousers, hair), confirm which clip
  the instruction belongs to before regenerating anything.

## Choosing the approach

| Situation                                                        | Approach                                                   | Why                                                                                                                                   |
| ---------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Keep the source motion and camera, swap in a known face          | identity `video-swap`                                      | Highest fidelity to the original. **It maps identity onto the source bodies** — anatomy, build and gender read-through do not change. |
| Source bodies are wrong (male frame, muscular arms, wrong build) | recreate with references                                   | Only a recreate regenerates anatomy. Accepts losing exact source fidelity.                                                            |
| Need >30s in one pass                                            | check for a long-form model first (some do 45s with audio) | Every stitch is a seam.                                                                                                               |
| Insert or replace one beat                                       | element/image-to-video insert into the original timeline   | Cheapest way to fix a section without re-rendering the rest.                                                                          |
| Dialogue or new voice needed                                     | model with native audio, or a separate sound pass          | See audio below.                                                                                                                      |
| Keep the performance and timing, new person or scene             | motion transfer                                            | Keeps the driving clip's motion; builds a new whole frame.                                                                            |
| Change only the mouth on existing footage                        | lipsync                                                    | Leaves every other pixel and the audio alone.                                                                                         |

Do not use a swap to fix a body: it cannot. Do not use a recreate to preserve a
specific performance: it will not.

Regenerating from a still invents the motion; it never matches a reference clip.
Motion transfer: Higgsfield Genjutsu, Wan 2.2 Animate, Viggle. Lipsync:
LatentSync, Wav2Lip, sync.so. Transcribe the source audio first and check that
the on-screen text matches what is said.

## Getting a source clip into a generator

- TikTok's CDN answers server-side fetches with 403, and a TikTok page URL is
  HTML, not media.
- Some upload tools return no usable presigned URL. What works everywhere for a
  source clip: publish it on a static site you control and give the provider's
  import tool that URL, after a range request (`curl -r 0-100000`) returns 206.

## Provider traps

Higgsfield:

- Media roles are schema keys (motion control takes `image_references` and
  `video_references`). A wrong role times out instead of erroring; read the
  model's real roles with `models_explore` (`action: get`, `model_id`).
- Motion transfer inherits duration and geometry from the driving clip and
  renders silent. Expect 10-20 minutes for 7 s at 1080p.
- Result URLs cannot be built from the job id. Use `rawUrl` from the job status
  verbatim and check the downloaded size before running ffmpeg.
- Output is HEVC. Deliver H.264 High + AAC with `-movflags +faststart`, re-mux
  laid-on audio (`-map 0:v -map 1:a`) and confirm codec and duration.
- A trained character (Soul) reproduces the body in its reference image and
  outranks the prompt. A head-and-shoulders reference carries no body: train
  from full-figure images. A new look means training a new one.
- Long clips: keep `image_references` identical across segments and re-roll one
  bad segment, not the whole clip. Never cut a beat out of the driving clip;
  swap in an equal-length beat so audio and duration stay intact.

Aggregators (SpicyAPI and similar):

- Closed models keep their vendor's content policy whoever hosts them; read the
  model's policy tier, not the host's.
- Signed result URLs expire in about an hour. Download at once.
- Catalogue "from" prices are the cheapest tier. Quote the exact input; the
  quote's maximum charge is the ceiling.
- Per-model limits surface as 400s (fixed 5 or 8 s durations, no audio,
  required resolutions). Read the model's schema before the first call.
- A LoRA loads only into the architecture it was trained on, so training a
  character fixes the model family.

Every model:

- A silent track still shows up as an audio stream. Check levels
  (`ffmpeg -af volumedetect`); a mean around -64 dB is silence.
- Say "absolutely static camera" even for locked-off shots. Hands often warp:
  check them in the contact sheet and re-roll the segment rather than the clip.

## Assembly

- Prefer one pass. When a source exceeds the model's ceiling, split on a beat
  and stitch with `videokit stitch`, which reports where each seam lands.
- A cold cut at motion reads as an edit. A cross-fade usually reads as a tell
  that two passes were joined.
- Check a frame either side of every seam (`videokit sheet --times 26.8,27.4`).
- Cut on beats, not on silence: the music must stay continuous.

## Audio

- Generated sound passes usually return **separate stems** (voice/sfx/music).
  Keep them: you can drop music, keep screams, or duck the bed later.
- Layering is `videokit mix --bed <original> --stem <new> --bed-db -20`. The
  bed keeps the ambience that makes it feel real; the stem carries the voice.
  Anything below about -20 dB stops being an effect and becomes a rumble.
- **Pad audio to picture length.** The classic silent tail is an audio track
  shorter than the video track; `videokit probe --strict` fails a build on it
  and `mix --pad-to` / `stitch` prevent it.
- Verify the voice with `videokit pitch`: a female-led soundtrack reports a
  median f0 well above 165 Hz and a high share of female-range frames. Wind and
  track noise register as low-frequency false positives, so read the
  percentages, not a single number.
- Never silently keep a male voice in a female character's clip. If the voice is
  on screen (a presenter), keeping it is defensible — but say so.

## Editing with a real timeline

For anything with cuts, captions, titles, keyframes or multiple lanes, drive an
editor over MCP rather than composing filter graphs. Concat
(github.com/jub0t/Concat) installs headless and serves its engine over stdio:

```
command: /usr/bin/concat
args: ["--mcp", "headless"]
env: { CONCAT_MCP_ROOTS: "<dirs you may write>" }
```

It edits by clip id, is undoable, and exports frame-accurately. Keep
`videokit`/ffmpeg for what an NLE is bad at: stream-copy muxing, loudness and
pitch measurement, size-capped preview encodes, contact sheets.

## Publishing and handing back

- Encode a review copy with `videokit preview` (default cap 24 MiB), publish it
  through the site's normal repo path (branch → PR → merge), then verify with a
  range request: 206 plus the expected `content-length`.
- Give the user a direct link to the file, not to a page that links to it.
- State what you checked visually and what you measured. Naming the one defect
  you fixed is worth more than a claim that everything is perfect.

## Pitfalls met in real work

- A model that swaps identity preserves the source **body**: muscular arms and
  the wrong legs cannot be fixed by better references.
- Joining two renders can leave audio shorter than video — silent tail.
- `-shortest` silently clips a clip that was meant to be longer.
- Provider MCP registries drop mid-session; re-enable the connection instead of
  assuming the tool vanished.
- Estimating a resolution discount ("roughly half") when the real figure is 60%
  cheaper is still being wrong. Read the number.
