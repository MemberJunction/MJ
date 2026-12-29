# Canon Multimodal Evaluation Fixtures (`@memberjunction/content-pipeline`)

## `sample-audio-clip.mp3`

- **Purpose:** Spoken audio evaluation fixture for Canon Slice 1b.4 (`MultimodalEvalCorpus.ts`, `mm-doc-04-sample-audio-clip`, D66). Shipped inside `dist/evaluation/gold-set/fixtures/` during `@memberjunction/content-pipeline` build so evaluation code works identically from source or compiled output without depending on unshipped `src/`. Delivered with zero accompanying transcript prose so multimodal models must genuinely listen to the audio bytes.
- **Provenance & Regeneration (Finding 190):**
  - **Model:** [`hexgrad/Kokoro-82M`](https://huggingface.co/hexgrad/Kokoro-82M) (`kokoro-v1_0.pth`, Hugging Face revision `f3ff3571791e39611d31c381e3a41a3af07b4987`)
  - **Package:** `kokoro==0.9.4` ([`hexgrad/kokoro`](https://github.com/hexgrad/kokoro))
  - **Voice:** `af_heart` (`voices/af_heart.pt`, `lang_code='a'` American English, `speed=1.0`, native `24,000 Hz`)
  - **Spoken Text:** `"Operations Paging Rotation. The on-call primary engineer rotates every Tuesday at nine AM UTC with a fifteen minute escalation window to the secondary engineer."`
  - **Transcoding:** `ffmpeg` (`Lavf63.1.102`, `libmp3lame`, mono, `16,000 Hz`, `24 kb/s`, metadata stripped via `-map_metadata -1`)
  - **Regeneration Script:** [`generate_sample_audio_clip.py`](./generate_sample_audio_clip.py)
  - **Regeneration Command:**
    ```bash
    uv run --python 3.12 --with "kokoro>=0.9.4" --with soundfile --with numpy --with pip \
      python3 packages/ContentPipeline/engine/src/evaluation/gold-set/fixtures/generate_sample_audio_clip.py
    ```
- **Technical Characteristics:**
  - Format: MPEG-1/2 Audio Layer 3 (`audio/mpeg`, mono)
  - Sample rate: `16,000 Hz` (`16 kHz`)
  - Bitrate: `24 kb/s`
  - Size: `37,160` bytes
  - Duration: `12312 ms` (`12.312 s` across `342` MPEG packets × `576` samples/packet at `16 kHz` per `afinfo`; `12.225 s` trimmed playback duration after MP3 encoder delay/padding per `ffprobe`)
- **License:**
  - `hexgrad/Kokoro-82M` weights, voice packs (`af_heart`), and `hexgrad/kokoro` runtime are licensed under the **Apache License 2.0** (verified on [`https://huggingface.co/hexgrad/Kokoro-82M`](https://huggingface.co/hexgrad/Kokoro-82M) and [`https://github.com/hexgrad/kokoro/blob/main/LICENSE`](https://github.com/hexgrad/kokoro/blob/main/LICENSE)), which permits commercial and open-source redistribution with attribution.
  - The spoken briefing text is original text authored for MemberJunction Canon Slice 1b.4 and contains zero third-party copyrighted material.
