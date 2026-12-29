---
"@memberjunction/testing-harbor": patch
"@memberjunction/testing-cli": patch
"@memberjunction/cli": patch
"@memberjunction/ng-testing": patch
---

Add Contract C Slice C/S-1 inert Harbor task bundle interoperability: `@memberjunction/testing-harbor` with strongly-typed `task.toml` parsing and validation, deterministic length-prefixed SHA-256 `taskDigestSha256` calculation, safe `reward.json` / `reward.txt` parsing, strict path-traversal/symlink/hardlink/archive-bomb defenses (including bounded pure-TS tar/tar.gz decoding), `MJ: Tests` `Configuration.harbor` import/export mapping, `mj harbor` CLI commands, and the standalone L1/L2 `<mj-harbor-import-preview>` widget using semantic `--mj-*` tokens and `mjButton` with zero untrusted code execution.
