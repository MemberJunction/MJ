---
'@memberjunction/storage': patch
'@memberjunction/livekit-room-server': patch
'@memberjunction/livekit-room-core': patch
'@memberjunction/server': patch
'@memberjunction/ng-mj-livekit-room': patch
'@memberjunction/ng-explorer-core': patch
---

Meet / LiveKit fixes (#7091): every room recording names its storage sink, built from the meeting-recording MJStorage account (object key from that account's driver, new `FileStorageBase.GetStorageKey`), so recording works on LiveKit Cloud; with `MJ_MEETING_RECORDING_STORAGE_PROVIDER` unset, recordings still go to the egress server's own storage as before. `StartMeeting` checks the LiveKit config before it writes, and on a meeting that is already Live it only rejoins. Explorer's Meetings screen starts the meeting when the host joins and ends it on "End meeting for everyone" (a failed end still stops the agents and is shown). The meeting agent picker offers every active agent, searchable.
