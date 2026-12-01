#!/usr/bin/env python3
"""
Regenerates fixtures/sample-audio-clip.mp3 for Canon Slice 1b.4 (mm-doc-04-sample-audio-clip)
using Kokoro-82M (https://huggingface.co/hexgrad/Kokoro-82M, Apache-2.0 license) and ffmpeg.

Usage:
    uv run --python 3.12 --with kokoro>=0.9.4 --with soundfile --with numpy --with pip \
        python3 generate_sample_audio_clip.py [output.mp3]
"""
import importlib.metadata
import subprocess
import sys
import tempfile
from pathlib import Path
import numpy as np
import soundfile as sf
from kokoro import KPipeline

SPOKEN_TEXT = (
    "Operations Paging Rotation. "
    "The on-call primary engineer rotates every Tuesday at nine AM UTC "
    "with a fifteen minute escalation window to the secondary engineer."
)
REPO_ID = "hexgrad/Kokoro-82M"
VOICE = "af_heart"
LANG_CODE = "a"  # American English
SPEED = 1.0
SAMPLE_RATE_NATIVE = 24000


def main() -> None:
    out_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "sample-audio-clip.mp3"
    pipeline = KPipeline(lang_code=LANG_CODE, repo_id=REPO_ID)
    chunks = []
    for _, _, audio in pipeline(SPOKEN_TEXT, voice=VOICE, speed=SPEED):
        chunks.append(np.asarray(audio, dtype=np.float32))
    if not chunks:
        raise RuntimeError("Kokoro KPipeline returned no audio chunks")
    full_audio = np.concatenate(chunks)

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        wav_path = Path(tmp.name)
    try:
        sf.write(str(wav_path), full_audio, SAMPLE_RATE_NATIVE)
        subprocess.run(
            [
                "ffmpeg", "-y", "-i", str(wav_path),
                "-ac", "1", "-ar", "16000", "-b:a", "24k",
                "-map_metadata", "-1",
                str(out_path),
            ],
            check=True,
        )
    finally:
        wav_path.unlink(missing_ok=True)

    kokoro_ver = importlib.metadata.version("kokoro")
    print(f"Generated {out_path} ({out_path.stat().st_size} bytes)")
    print(f"kokoro=={kokoro_ver}, repo_id={REPO_ID}, voice={VOICE}, lang_code={LANG_CODE}, speed={SPEED}")
    print(f"text={SPOKEN_TEXT!r}")


if __name__ == "__main__":
    main()
