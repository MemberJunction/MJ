---
"@memberjunction/ng-conversations": patch
---

Realtime overlay: opening the hidden surface panel onto a channel or an artifact now lands on that tab. `OpenSurfacePanel(channelId)` used to land on the first tab (the Whiteboard), and a run card's artifact did not open a hidden panel at all (#6390). Every open request now goes through one path that hands the landing to the panel once it renders.
