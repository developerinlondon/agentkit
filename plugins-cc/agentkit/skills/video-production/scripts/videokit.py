#!/usr/bin/env python3
"""videokit — the mechanical video operations an agent needs, without the ffmpeg archaeology.

Judgement (which model, which reference, when to spend credits) lives in the
skill. This file only does the things that must be done exactly the same way
every time, and that are easy to get subtly wrong by hand:

  probe      what is in this file (streams, duration, size)
  preview    encode a review copy that a host will actually serve (size-capped)
  pitch      measure where a soundtrack's voices sit (is this a man or a woman?)
  mix        lay stems under a bed at given levels, padded to picture length
  stitch     join parts into one master, with the audio padded and seams reported
  sheet      contact sheet of chosen times, for looking at footage without a GUI

Design rules, learned the hard way:
  * Never trust a container's duration for its audio length; measure both.
  * Never claim a soundtrack has no male voice without measuring it.
  * Never publish a file without checking the host actually serves it.
  * Prefer stream copy; only re-encode when you must (previews, stitches).

No third-party Python. ffmpeg and ffprobe must be on PATH.
"""

from __future__ import annotations

import argparse
import array
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import wave

FFMPEG = shutil.which("ffmpeg") or "ffmpeg"
FFPROBE = shutil.which("ffprobe") or "ffprobe"


def die(msg: str, code: int = 1) -> "None":
    print(f"videokit: {msg}", file=sys.stderr)
    raise SystemExit(code)


def run(cmd: list[str], check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, check=check)


def probe(path: str) -> dict:
    if not os.path.exists(path):
        die(f"no such file: {path}")
    out = run([FFPROBE, "-v", "error", "-show_entries",
               "stream=codec_type,codec_name,width,height,r_frame_rate,channels,sample_rate",
               "-show_entries", "format=duration,size,bit_rate",
               "-of", "json", path]).stdout
    data = json.loads(out or "{}")
    streams = data.get("streams", [])
    dur = float(data.get("format", {}).get("duration") or 0)
    size = int(data.get("format", {}).get("size") or 0)
    video = [s for s in streams if s.get("codec_type") == "video"]
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    return {
        "path": path,
        "duration": round(dur, 3),
        "size_bytes": size,
        "size_mb": round(size / 1048576, 2),
        "has_video": bool(video),
        "has_audio": bool(audio),
        "video": video[0] if video else None,
        "audio": audio[0] if audio else None,
    }


def audio_duration(path: str) -> float:
    """Audio stream length specifically — it is routinely shorter than the video."""
    out = run([FFPROBE, "-v", "error", "-select_streams", "a:0",
               "-show_entries", "stream=duration", "-of", "csv=p=0", path]).stdout.strip()
    try:
        return float(out)
    except ValueError:
        return 0.0


def video_duration(path: str) -> float:
    out = run([FFPROBE, "-v", "error", "-select_streams", "v:0",
               "-show_entries", "stream=duration", "-of", "csv=p=0", path]).stdout.strip()
    try:
        return float(out)
    except ValueError:
        return float(probe(path)["duration"])


# ---------------------------------------------------------------- commands

def cmd_probe(args) -> None:
    info = probe(args.input)
    # the mismatch that silently mutes a finished clip
    if info["has_video"] and info["has_audio"]:
        vd, ad = video_duration(args.input), audio_duration(args.input)
        info["stream_lengths"] = {"video": round(vd, 3), "audio": round(ad, 3)}
        if vd and ad and vd - ad > 0.15:
            info["warning"] = (
                f"audio is {vd - ad:.2f}s shorter than video; the tail will be silent "
                "unless it is padded (see `stitch` or `mix --pad-to`)"
            )
    print(json.dumps(info, indent=2))
    if args.strict and info.get("warning"):
        die(info["warning"], 2)


def cmd_preview(args) -> None:
    """Encode a review copy small enough for static hosts (Cloudflare Pages caps 25 MiB).

    A 200 from a host is not proof of a video: Pages answers 200 with the site's
    HTML fallback for a file it dropped. That is why the size cap exists and why
    the caller must verify with a range request afterwards.
    """
    limit = args.max_mb * 1048576
    target_h = args.height
    src_h = (probe(args.input).get("video") or {}).get("height") or 1280
    if target_h >= src_h:
        target_h = max(360, src_h)

    out = args.output
    cmd = [FFMPEG, "-v", "error", "-y", "-i", args.input,
           "-vf", f"scale=-2:{target_h}",
           "-c:v", "libx264", "-crf", str(args.crf), "-preset", args.preset,
           "-pix_fmt", "yuv420p"]
    if probe(args.input)["has_audio"]:
        cmd += ["-c:a", "aac", "-b:a", args.audio_bitrate]
    cmd += ["-movflags", "+faststart", out]
    run(cmd, check=False)

    size = os.path.getsize(out) if os.path.exists(out) else 0
    if size > limit and os.path.exists(out):
        # one more pass, lower bitrate of the same story
        print(f"videokit: {size/1048576:.1f} MB over the {args.max_mb} MB cap, recoding harder",
              file=sys.stderr)
        run([FFMPEG, "-v", "error", "-y", "-i", args.input,
             "-vf", f"scale=-2:{max(360, int(target_h*0.75))}",
             "-c:v", "libx264", "-crf", str(min(34, args.crf + 4)), "-preset", args.preset,
             "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
             "-movflags", "+faststart", out], check=False)
        size = os.path.getsize(out) if os.path.exists(out) else 0

    print(json.dumps({
        "output": out,
        "size_mb": round(size / 1048576, 2),
        "cap_mb": args.max_mb,
        "under_cap": size <= limit,
        "height": target_h,
        "verify": "range-request the published URL and require 206 + a matching content-length",
    }, indent=2))
    if size > limit:
        die("still over the cap; lower --height or raise --crf", 3)


def _pcm(path: str, seconds: float | None = None) -> tuple[array.array, int]:
    tmp = tempfile.mkdtemp(prefix="videokit-")
    wav = os.path.join(tmp, "a.wav")
    cmd = [FFMPEG, "-v", "error", "-y", "-i", path, "-vn", "-ac", "1", "-ar", "22050"]
    if seconds:
        cmd += ["-t", str(seconds)]
    cmd += [wav]
    run(cmd)
    with wave.open(wav) as w:
        sr = w.getframerate()
        data = array.array("h")
        data.frombytes(w.readframes(w.getnframes()))
    shutil.rmtree(tmp, ignore_errors=True)
    return data, sr


def cmd_pitch(args) -> None:
    """Autocorrelation pitch over loud frames.

    Median f0 is the number that matters: a room of women screaming sits far
    above 165 Hz, a man talking sits near 100-130. Percentages are reported
    because wind and track noise register as low-frame false positives — say
    "85% of voiced frames are female-range", never "no male voice, trust me".
    """
    data, sr = _pcm(args.input)
    if not data:
        die("no audio in that file")
    win = int(0.05 * sr)
    pitches: list[float] = []
    rms_all = 0.0
    count = 0
    for i in range(0, len(data) - win, win):
        frame = data[i:i + win]
        rms = math.sqrt(sum((s / 32768.0) ** 2 for s in frame) / len(frame))
        rms_all += rms
        count += 1
        if rms < args.gate:
            continue
        mean = sum(frame) / len(frame)
        f = [s - mean for s in frame]
        lo, hi = int(sr / args.max_hz), int(sr / args.min_hz)
        hi = min(hi, len(f) - 1)
        corr = _autocorr(f, lo, hi)
        k = max(range(lo, hi), key=lambda j: corr[j])
        if corr[k] > 0.3 * corr[0]:
            pitches.append(sr / k)
    if not pitches:
        die("nothing loud enough to measure; lower --gate")
    p = sorted(pitches)
    med = p[len(p) // 2]
    low = 100.0 * sum(1 for x in p if x < 140) / len(p)
    fem = 100.0 * sum(1 for x in p if 165 <= x <= 500) / len(p)
    print(json.dumps({
        "voiced_frames": len(p),
        "median_f0_hz": round(med, 1),
        "pct_below_140_hz": round(low, 1),
        "pct_female_range_165_500_hz": round(fem, 1),
        "mean_rms": round(rms_all / max(1, count), 4),
        "verdict": ("female-dominant" if fem >= 70 and med >= 165 else
                    "mixed or low — listen before claiming women's voices"),
    }, indent=2))


def _autocorr(f: list[float], lo: int, hi: int) -> list[float]:
    """Correlation at lags lo..hi only — the voice band, not the whole signal."""
    n = len(f)
    out = [0.0] * (hi + 1)
    norm = sum(x * x for x in f) or 1.0
    for lag in range(lo, hi + 1):
        s = 0.0
        for i in range(n - lag):
            s += f[i] * f[i + lag]
        out[lag] = s
    out[0] = norm
    return out


def cmd_mix(args) -> None:
    """Lay a stem under a bed at given gain, then pad to picture length.

    The common failure: the picture is longer than the mixed audio, so the last
    seconds go silent and it reads as a bug in the edit rather than the audio.
    """
    pad_to = args.pad_to
    if pad_to is None and args.video:
        pad_to = video_duration(args.video)
    inputs = [args.bed] + args.stems
    cmd = [FFMPEG, "-v", "error", "-y"]
    for f in inputs:
        cmd += ["-i", f]
    chains = []
    for i, _ in enumerate(inputs):
        gain = args.bed_db if i == 0 else args.stem_db
        # A bed that carries unwanted voices keeps its texture if you thin the
        # band the voices live in instead of ducking the whole recording.
        if i == 0 and args.bed_hp:
            chains.append(
                f"[{i}:a]highpass=f={args.bed_hp}:poles=2,volume={gain}dB[v{i}]")
        elif i == 0 and args.bed_lp:
            chains.append(
                f"[{i}:a]lowpass=f={args.bed_lp}:poles=2,volume={gain}dB[v{i}]")
        else:
            chains.append(f"[{i}:a]volume={gain}dB[v{i}]")
    mix_in = "".join(f"[v{i}]" for i in range(len(inputs)))
    filt = ";".join(chains) + f";{mix_in}amix=inputs={len(inputs)}:duration=longest:dropout_transition=0,alimiter=limit=0.95"
    if pad_to:
        filt += f",apad=whole_dur={pad_to}"
    out_wav = os.path.join(tempfile.mkdtemp(prefix="videokit-"), "mix.wav")
    cmd += ["-filter_complex", filt, "-ar", "44100", out_wav]
    run(cmd)

    if args.video:
        outfile = args.output
        run([FFMPEG, "-v", "error", "-y", "-i", args.video, "-i", out_wav,
             "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy",
             "-c:a", "aac", "-b:a", "192k"] + (["-t", str(pad_to)] if pad_to else []) +
            ["-movflags", "+faststart", outfile])
        print(json.dumps({
            "output": outfile,
            "video_seconds": round(video_duration(outfile), 3),
            "audio_seconds": round(audio_duration(outfile), 3),
            "bed_db": args.bed_db, "stem_db": args.stem_db,
            "padded_to": round(pad_to, 3) if pad_to else None,
        }, indent=2))
    else:
        shutil.copy(out_wav, args.output)
        print(json.dumps({"output": args.output,
                          "audio_seconds": round(audio_duration(args.output), 3)}, indent=2))


def cmd_stitch(args) -> None:
    """Join parts into one master and print where the seams land.

    Parts are joined on the timeline, not cross-faded: on fast footage a cut is
    an edit, and a dissolve is usually a tell that two passes were stitched.
    Audio is padded to the video length so the tail never goes quiet.
    """
    if len(args.parts) < 2:
        die("stitch needs at least two parts")
    infos = [probe(p) for p in args.parts]
    for i in infos:
        if not i["has_video"]:
            die(f"{i['path']} has no video stream")

    tmp = tempfile.mkdtemp(prefix="videokit-")
    cmd = [FFMPEG, "-v", "error", "-y"]
    for p in args.parts:
        cmd += ["-i", p]
    streams = ""
    concat_in = ""
    for i in range(len(args.parts)):
        streams += f"[{i}:v:0][{i}:a:0]" if infos[i]["has_audio"] else f"[{i}:v:0]"
        concat_in += f"[{i}:v:0]"
    vh = (infos[0]["video"] or {}).get("height")
    vw = (infos[0]["video"] or {}).get("width")
    filt = (f"{''.join(f'[{i}:v:0]' for i in range(len(args.parts)))}"
            f"concat=n={len(args.parts)}:v=1:a=0[v]")
    audio_sources = [i for i, inf in enumerate(infos) if inf["has_audio"]]
    # Pad the joined audio to the joined picture length. Without this the last
    # fraction of a second is silent and reads as a broken export.
    total_est = sum(video_duration(p) for p in args.parts)
    if len(audio_sources) == len(args.parts):
        filt += ";" + "".join(f"[{i}:a:0]" for i in range(len(args.parts))) + \
                f"concat=n={len(args.parts)}:v=0:a=1,apad=whole_dur={total_est},atrim=0:{total_est}[a]"
    out_wav = os.path.join(tmp, "joined.wav")
    if audio_sources and len(audio_sources) == len(args.parts):
        run(cmd + ["-filter_complex", filt, "-map", "[v]", "-map", "[a]",
                   "-c:v", "libx264", "-crf", str(args.crf), "-preset", "veryfast",
                   "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
                   "-movflags", "+faststart", args.output])
    else:
        run(cmd + ["-filter_complex", filt, "-map", "[v]",
                   "-c:v", "libx264", "-crf", str(args.crf), "-preset", "veryfast",
                   "-pix_fmt", "yuv420p", "-movflags", "+faststart", args.output])

    total_v = video_duration(args.output)
    seams, acc = [], 0.0
    for inf in infos[:-1]:
        acc += inf["duration"]
        seams.append(round(acc, 3))
    print(json.dumps({
        "output": args.output,
        "parts": [{"path": p, "duration": i["duration"]} for p, i in zip(args.parts, infos)],
        "seams_seconds": seams,
        "video_seconds": round(total_v, 3),
        "audio_seconds": round(audio_duration(args.output), 3),
        "note": "check a frame either side of each seam; a cut at motion reads as an edit",
    }, indent=2))


def cmd_sheet(args) -> None:
    times = [float(t) for t in args.times.split(",")]
    tmp = tempfile.mkdtemp(prefix="videokit-")
    files = []
    for n, t in enumerate(times):
        f = os.path.join(tmp, f"f{n}.png")
        run([FFMPEG, "-v", "error", "-y", "-ss", str(t), "-i", args.input,
             "-frames:v", "1", "-vf", f"scale=-2:{args.height}", f])
        if os.path.exists(f):
            files.append(f)
    if not files:
        die("no frames extracted")
    out = args.output
    cols = min(len(files), args.cols)
    rows = math.ceil(len(files) / cols)
    run([FFMPEG, "-v", "error", "-y", "-i", os.path.join(tmp, "f%d.png"),
         "-filter_complex", f"tile={cols}x{rows}", "-frames:v", "1", out], check=False)
    print(json.dumps({"output": out, "times": times, "frames": len(files)}, indent=2))


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="videokit", description=__doc__.split("\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)

    q = sub.add_parser("probe", help="inspect a media file")
    q.add_argument("input")
    q.add_argument("--strict", action="store_true", help="exit 2 on an audio/video length mismatch")
    q.set_defaults(func=cmd_probe)

    q = sub.add_parser("preview", help="encode a size-capped review copy")
    q.add_argument("input")
    q.add_argument("-o", "--output", required=True)
    q.add_argument("--max-mb", type=float, default=24.0)
    q.add_argument("--height", type=int, default=960)
    q.add_argument("--crf", type=int, default=26)
    q.add_argument("--preset", default="veryfast")
    q.add_argument("--audio-bitrate", default="128k")
    q.set_defaults(func=cmd_preview)

    q = sub.add_parser("pitch", help="measure where the voices sit")
    q.add_argument("input")
    q.add_argument("--gate", type=float, default=0.02)
    q.add_argument("--min-hz", type=float, default=70)
    q.add_argument("--max-hz", type=float, default=400)
    q.set_defaults(func=cmd_pitch)

    q = sub.add_parser("mix", help="lay stems under a bed, padded to picture")
    q.add_argument("--bed", required=True)
    q.add_argument("--stem", dest="stems", action="append", default=[])
    q.add_argument("--bed-db", type=float, default=-14.0)
    q.add_argument("--stem-db", type=float, default=0.0)
    q.add_argument("--bed-hp", type=float, default=0.0,
                   help="high-pass the bed (Hz) to thin out voices under it "
                        "while keeping the texture above them")
    q.add_argument("--bed-lp", type=float, default=0.0,
                   help="low-pass the bed (Hz) to keep rumble and drop voices")
    q.add_argument("--video")
    q.add_argument("--pad-to", type=float)
    q.add_argument("-o", "--output", required=True)
    q.set_defaults(func=cmd_mix)

    q = sub.add_parser("stitch", help="join parts into one master")
    q.add_argument("parts", nargs="+")
    q.add_argument("-o", "--output", required=True)
    q.add_argument("--crf", type=int, default=20)
    q.set_defaults(func=cmd_stitch)

    q = sub.add_parser("sheet", help="contact sheet of chosen times")
    q.add_argument("input")
    q.add_argument("-o", "--output", required=True)
    q.add_argument("--times", default="1,5,10")
    q.add_argument("--cols", type=int, default=3)
    q.add_argument("--height", type=int, default=600)
    q.set_defaults(func=cmd_sheet)
    return p


def main() -> None:
    args = build_parser().parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
