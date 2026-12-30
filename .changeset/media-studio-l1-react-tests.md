---
"@memberjunction/artifacts-core": patch
"@memberjunction/artifacts-react": patch
"@memberjunction/ng-media-player": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/react-display-showcase": patch
---

Lift Media Studio and Media Player to framework-free L0 models/state and L1 Vanilla DOM controllers (`MJMediaPlayerController`, `MJMediaStudioController`) in `@memberjunction/artifacts-core`, add React 19 `L1R`/`L2R` wrappers (`MJMediaPlayer`, `MJMediaStudio`, `MJConnectedMediaPlayer`, `MJConnectedMediaStudio`) in `@memberjunction/artifacts-react`, thin Angular `<mj-media-player>` and `<mj-media-studio>` wrappers to delegate to the shared L1 controllers, wire interactive Media Studio & Media Player tabs into `@memberjunction/react-display-showcase`, and expand unit, deterministic integration (`IT260` `MAS6`), and browser regression (`T196`–`T200`) test coverage.
