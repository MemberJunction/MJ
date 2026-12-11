---
"@memberjunction/ai-agents": patch
---

Mark `MJConversationDetailEntityExtended.MarkServerProvenance()` when server code stamps turn provenance (`SourceTypeID`/`SourceEntityID`/`SourceRecordID`), fixing Wake Now and routine `RunAgentInConversation` failures under non-System users and ensuring all server-side provenance writers explicitly declare provenance authority.
