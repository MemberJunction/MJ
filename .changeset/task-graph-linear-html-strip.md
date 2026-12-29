---
"@memberjunction/server": patch
---

Replace regex-based HTML stripping in `TaskGraphContinuationDeliverer.extractOutputExcerpt` with a single-pass linear-time (`O(n)`) tag stripper that removes `<script>` and `<style>` blocks (including whitespace/attributes on closing tags and unclosed blocks), HTML comments, and remaining tags without backtracking (#6478, CodeQL alert 627).
