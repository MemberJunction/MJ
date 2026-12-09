---
"@memberjunction/core": minor
"@memberjunction/ai-huggingface": minor
"@memberjunction/integration-test-suite": minor
---

Revoke `SELECT` on `vwNotetakerSessions` from `cdp_Developer` and `cdp_Integration` again. The Live Call Agent migration's regenerated view had re-granted it, though metadata gives those roles no read access to `MJ: Notetaker Sessions`. Also pin the new `notetaker-live-call-agent` integration bundle in the check-registry coverage guard, and update the HuggingFace realtime capabilities test for the listen-only capability flags it now inherits.
