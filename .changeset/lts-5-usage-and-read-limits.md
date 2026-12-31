---
"@memberjunction/core-actions": patch
"@memberjunction/server": patch
---

Makes the default usage and read limits easier to find and raise. The MJServer README now lists each limit, its default, the message a user sees when it is reached and the `mj.config.cjs` setting that raises it. When **Send Single Message** refuses a message, the server log now gives the reason, such as the daily recipient limit, without listing the recipients. The caller still sees the same general message.
