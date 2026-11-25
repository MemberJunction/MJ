---
"@memberjunction/messaging-adapters": patch
---

Teams: a form answer (an Adaptive Card Submit button) no longer shows "Something went wrong. Please try again." when the agent run takes more than a few seconds. The webhook now answers Teams at once, and the agent runs in a new turn on the same conversation. The sender email is found before that, from the original Teams activity.
