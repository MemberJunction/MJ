---
"@memberjunction/integration-test-suite": patch
---

IT128's PB15 times the BaseEngine PKMap-vs-linear delta merge as the median of seven 100-delta batches per side instead of one. A single batch takes ~0.1-0.4 ms, so one GC pause inside it (5 ms on a host with a large live heap) dropped the speedup ratio from ~100x to 3.5x and failed PB18's 5x floor; the only slow batch in 300 measured overlapped a 5.04 ms GC.
