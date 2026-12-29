---
"@memberjunction/mobile-app": patch
---

After sign-out, the mobile app no longer writes the signed-out session's metadata back to local storage. Before, a save that was waiting or running, or a sign-in cancelled by the sign-out, could store it again after sign-out cleared it. The workspace-switch tests also no longer hang now and then on a save left over from an earlier test.
