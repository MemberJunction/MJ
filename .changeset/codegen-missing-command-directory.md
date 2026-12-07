---
"@memberjunction/codegen-lib": patch
---

A CodeGen command whose working directory is missing (the default AFTER commands are MJ-monorepo paths, absent in an Open App repo) is now reported as that command failing. Its spawn produced no child, and passing the undefined pid to `tree-kill` threw out of the event handler and crashed CodeGen after all its work was written.
