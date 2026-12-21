---
"@memberjunction/open-app-engine": patch
---

Stream `.tar.gz` decompression when downloading Open App migrations so repositories that unpack past 512 MB (such as `MemberJunction/Integrations`) succeed without buffering the full uncompressed archive in memory. Clean up partial files and subdirectories on extraction or download failure, harden tar header/size/file-count limits and truncation checks, rename the new streaming export to `ExtractSqlFilesFromTarGzStreaming`, and ensure PostgreSQL `-pg` migration downloads only fall back to the declared directory when the `-pg` variant is absent or empty.
