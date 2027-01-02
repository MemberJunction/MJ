# @memberjunction/artifacts-react

## 6.3.0-edge.9

### Patch Changes

- 5aa05e8: Lift Media Studio and Media Player to framework-free L0 models/state and L1 Vanilla DOM controllers (`MJMediaPlayerController`, `MJMediaStudioController`) in `@memberjunction/artifacts-core`, add React 19 `L1R`/`L2R` wrappers (`MJMediaPlayer`, `MJMediaStudio`, `MJConnectedMediaPlayer`, `MJConnectedMediaStudio`) in `@memberjunction/artifacts-react`, thin Angular `<mj-media-player>` and `<mj-media-studio>` wrappers to delegate to the shared L1 controllers, wire interactive Media Studio & Media Player tabs into `@memberjunction/react-display-showcase`, and expand unit, deterministic integration (`IT260` `MAS6`), and browser regression (`T196`–`T200`) test coverage.
- 0fc1764: Add per-production configurable TTS model, vendor, voice, Brand Kit inheritance, and provider-capability-aware audio settings to Media Studio driven live by active TTS models in `MJ: AI Models`, with full L0/L1 Vanilla DOM, React 19 L1R/L2R (`@memberjunction/artifacts-react`), Angular L3A (`<mj-media-tts-settings>`), `GeminiAudioGenerator`, OpenAI TTS voice/instruction improvements, and `MediaStudio.GetTTSCatalog` / `MediaStudio.PreviewTTSVoice` Remote Operations.
- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [a753621]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [2fb1a39]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [5aa05e8]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [c9e096d]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/graphql-dataprovider@6.3.0-edge.9
  - @memberjunction/ai-engine-base@6.3.0-edge.9
  - @memberjunction/artifacts-core@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
