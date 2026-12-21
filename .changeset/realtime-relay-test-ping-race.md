---
"@memberjunction/server": patch
---

Make the realtime relay's 2 MiB frame test immune to ping timing. The test ran with pings every 40 ms and two missed pongs allowed, so on a loaded CI runner the relay could drop the upstream as silent and close the browser with 1014 before the 1009 frame-size close the test checks for. The test now uses pings too rare to interfere.
