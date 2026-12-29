---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
---

Mount `@memberjunction/html-editor-core/dom` (`MJHtmlEditorController`) directly inside Inbox's inline Reply composer and New Message Compose modal for true WYSIWYG formatting (bold, italic, underline, strikethrough, inline code, bullet/numbered lists, blockquote, inline link popover, paste fidelity, dual `BodyHTML` + `BodyPlainText` output, and `Cmd/Ctrl+Enter` send), forward `BodyHTML` through `@memberjunction/ng-inbox-workspace`, and add an XSS-safe L0 Markdown-to-HTML / Slack `mrkdwn` fallback engine (`@memberjunction/inbox-core` + `@memberjunction/inbox-server`) so Teams (`contentType: 'html'`), Outlook (`HTMLBody`), Gmail (`multipart/alternative`), Slack (`mrkdwn`), and persisted outbound `MJ: Inbox Messages` rows always render crisp rich formatting for both WYSIWYG and plain-text/Markdown callers.
