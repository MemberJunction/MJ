---
'@memberjunction/storage': patch
'@memberjunction/livekit-room-server': patch
'@memberjunction/livekit-room-core': patch
'@memberjunction/server': patch
'@memberjunction/ng-mj-livekit-room': patch
'@memberjunction/ng-explorer-core': patch
---

Meet / LiveKit fixes (#7091): every room recording names its storage sink, built from the meeting-recording MJStorage account, so recording works on LiveKit Cloud; `StartMeeting` checks the LiveKit config before it writes; Explorer's Meetings screen starts the meeting when the host joins and ends it on "End meeting for everyone"; the meeting agent picker offers every active agent, searchable.
