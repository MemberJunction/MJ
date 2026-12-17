---
"@memberjunction/ai-agents": patch
"@memberjunction/react-runtime": patch
"@memberjunction/realtime-runtime": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-explorer-core": patch
---

The floating live call now has one header, labeled controls and a shared panel for screen visibility and optional tab control. Its minimized bar keeps a green call indicator on a softer, theme-aware background.

Users can mute and unmute the microphone from the minimized live call bar. The floating bar and expanded controls share the same microphone state.

Realtime agents prefer direct app tools during screen sharing. Users can stop sharing and revoke control from the source indicator without leaving the call.

Agents can list, add, and move sections in an editable Card Grid dashboard on Home or in the dashboard editor. Changes stay in the draft until the user saves.

ComponentSpec dashboards use their own data provider. An unavailable AI method no longer prevents the rest of a dashboard from rendering.
