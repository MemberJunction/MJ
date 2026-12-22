---
"@memberjunction/ai-mcp-server": patch
---

Add two read-only MCP file tools, off by default (`mcpServerSettings.fileTools.enabled`). `List_Record_Files` lists the files attached to a record and `Get_File_Text` returns the text of a PDF, Word, Excel or plain text file, in parts when it is long. Both run as the signed-in user, so `MJ: Files` permissions, row filters and the storage access check apply, and `allowedCategories` can limit them to named file categories.
