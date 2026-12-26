---
"@memberjunction/actions-base": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-prompts": patch
"@memberjunction/pii-protection-mj": patch
"@memberjunction/pii-presidio": patch
"@memberjunction/pii-local-gliner": patch
"@memberjunction/ai-agents": patch
"@memberjunction/export-engine": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/a2aserver": patch
"@memberjunction/db-auto-doc": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Protect prompt messages and agent action outputs with opt-in PII redaction, pseudonymization or blocking. Restore authorized responses and streams while keeping prompt-run logs scrubbed. Add export and post-permission MCP and A2A scrubbing, optional Presidio and local GLiNER detectors, and a DBAutoDoc advisor that reports aggregate findings and proposes field protection settings.

Prevent read-only agents from invoking actions that disallow tainted input even when the action declares itself a read.
