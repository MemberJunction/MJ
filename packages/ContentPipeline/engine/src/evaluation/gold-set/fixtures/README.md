# Canon Multimodal Evaluation Fixtures (`@memberjunction/content-pipeline`)

## `sample-audio-clip.mp3`

- **Purpose:** Spoken audio evaluation fixture for Canon Slice 1b.4 (`MultimodalEvalCorpus.ts`, `mm-doc-04-sample-audio-clip`, D66). Shipped inside `dist/evaluation/gold-set/fixtures/` during `@memberjunction/content-pipeline` build so evaluation code works identically from source or compiled output without depending on unshipped `src/`.
- **Provenance:** Generated locally using macOS `/usr/bin/say` text-to-speech and transcoded via `ffmpeg` (`Lavf63.1.102`) from an original briefing sentence authored specifically for Canon Slice 1b.4 reciting the `Operations Paging Rotation` policy (delivered with zero accompanying transcript prose so multimodal models must genuinely listen to the audio bytes).
- **Technical Characteristics:**
  - Format: MPEG-1/2 Audio Layer 3 (`audio/mpeg`, mono)
  - Sample rate: `16,000 Hz` (`16 kHz`)
  - Bitrate: `24 kb/s`
  - Size: `29,600` bytes
  - Duration: `9792 ms` (`9.792 s` across `272` MPEG packets × `576` samples/packet at `16 kHz` per `afinfo`; `9.7005 s` trimmed playback duration after MP3 encoder delay/padding per `ffprobe`)
- **License:** Covered under the MemberJunction repository license (`BUSL-1.1`, see `packages/ContentPipeline/engine/package.json`). Contains zero third-party copyrighted audio.
