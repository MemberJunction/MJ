---
"@memberjunction/ng-explorer-settings": patch
"@memberjunction/ng-conversations": patch
---

Restore default Angular style encapsulation (`ViewEncapsulation.Emulated`) on `UserDialogComponent`, `RoleDialogComponent`, and `PermissionDialogComponent` so their `.section-header` and `.section-title` styles do not leak globally into `<head>` and turn Chat conversation list section headers dark-on-dark. Also explicitly declare typography, color, border, and zero margin on `.section-header` and `.section-title` in `ConversationListComponent` so section headers do not rely on parent inheritance.
