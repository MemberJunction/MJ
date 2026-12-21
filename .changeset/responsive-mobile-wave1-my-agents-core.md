---
"@memberjunction/ng-ui-components": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-conversations": patch
---

Improve mobile responsiveness (`390×844`) across **My Agents**, **Explorer Shell**, **Data Explorer**, **Home**, **Conversations**, and **Workflows** with zero desktop (`1440×900`) regressions:

- **`@memberjunction/ng-ui-components`**: Allow `<mj-page-header>` primary row to wrap cleanly on mobile (`<= 768px`) so multi-action headers and `[meta]` stat badges never collapse the title, overlap pills, or clip past the viewport; add `visibility: hidden` + `pointer-events: none` to closed `<mj-slide-panel>` and `<mj-dialog>` surfaces and use `100dvh` / `100vw` on mobile.
- **`@memberjunction/ng-explorer-core`**: Compact mobile shell header spacing and icon button widths (`<= 768px` / `<= 480px`) so all header controls including the user avatar fit cleanly within `390px` viewports without right-edge clipping.
- **`@memberjunction/ng-dashboards`**: Align My Agents panel headers and collapse controls cleanly on narrow viewports, make compact agent strips fluid (`minmax(min(100%, 220px), 1fr)`), collapse Data Explorer's left navigation rail into a mobile slide-over drawer (`<= 768px`) while preserving desktop split-pane layout and saved preferences, hide closed Quick Access panels from hit-testing/overflow, reserve bottom clearance for the floating chat FAB on Home/Data Explorer/Workflows, and stack Workflows Studio run split panes on narrow viewports.
- **`@memberjunction/ng-conversations`**: Align mobile conversation sidebar drawer flush with the `60px` Explorer header (`top: 60px; height: calc(100dvh - 60px)`), prevent off-screen visibility/hit-testing when closed, and size cleanly to `min(300px, 85vw)`.
