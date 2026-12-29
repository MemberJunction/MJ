---
"@memberjunction/core-entities": patch
"@memberjunction/inbox-server": patch
"@memberjunction/meeting-providers": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add generalized Graph Related Context remote operations (`Graph.GetRelatedContext`, `Graph.ConfirmRelatedContext`, `Graph.DismissRelatedContext`, `Graph.RecordContext`) with Stage 1 broad RLS-scoped recall, Stage 2 fast Decision Model (`Gemini Decision 2`) classification and noise filtering, 3-target directed outbound federation (Canon concepts, entity rows, artifacts/tracked files/external storage pointer concepts), and Inbox & Notetaker graph contributors.
