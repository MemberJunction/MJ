---
"@memberjunction/messaging-adapters": patch
---

Messaging adapters: when a reply has a report (an artifact that MJ Explorer runs as a live component, such as the Report and Component types), the reply now shows the report title and description, and the Explorer button is "Open report". The new `ReportPreviewImages` setting (`'Off'` by default, `'DirectMessages'` or `'AllChats'`) posts a picture of the report after the reply. MJAPI makes the picture in a headless Chromium browser with the sender's data permissions. Teams shows it as an inline image, and Slack uploads it as a file. A report with no code yet (Skip writes requirements first) gets a picture of the HTML mockup from its requirements, marked "(mockup)". The mockup page runs no scripts and makes no network requests. A report saved as a reference to a component registry (a finished Skip report) is fetched from that registry before the render, with the same address and API key rules as MJ Explorer.
