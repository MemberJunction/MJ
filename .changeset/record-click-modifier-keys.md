---
"@memberjunction/core": minor
"@memberjunction/computer-use": minor
"@memberjunction/computer-use-engine": minor
"@memberjunction/core-entities": minor
---

A replay script now stores the modifier keys of a click (Shift, Control, Alt, Meta, ControlOrMeta), and replay holds the same keys. The keys come from the click itself and from a `KeyDown` that is still held, also from an earlier step. A model run that takes over after a failed replay no longer records a script, because the replay changed saved settings and data first. The new run switch `CU_FORCE_TIER=llm` starts every test with the model, to record a script from a clean start. The `MJ: Tests` replay script JSON type gets the `Modifiers` field. Replay now puts the run's variable values into target names and URL guards too, so a step whose element name holds the test user's name matches the live page.
