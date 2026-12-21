---
"@memberjunction/server": patch
---

Make the realtime relay tests immune to ping timing. They ran with pings every 40 ms and two missed pongs allowed, so on a loaded CI runner the relay could drop a leg as silent and close the browser with 1014 before the close a test checks for (seen on the 2 MiB frame test, which expects 1009). The shared test limits now ping too rarely to fire during a test, and the tests about pings opt in to a 100 ms interval.
