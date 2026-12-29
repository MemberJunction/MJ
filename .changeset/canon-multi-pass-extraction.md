---
"@memberjunction/content-pipeline": minor
"@memberjunction/content-pipeline-base": minor
---

Canon extraction can now read each text section more than once to raise recall. Set `GraphExtractionPasses` (1–3, default 1) on a content source: later passes are shown what earlier passes found and asked only for what they missed, and the passes are merged with earlier items winning. Passes stop as soon as one adds nothing, a failed later pass keeps what earlier passes found, and media sections are extracted once. Each pass is a full model call, so spend grows with the pass count; changing the count re-extracts affected sections.
