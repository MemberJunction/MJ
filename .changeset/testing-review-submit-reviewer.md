---
"@memberjunction/ng-dashboards": patch
---

Testing dashboard: Submit on the Review tab now saves the review. The feedback record did not get the required reviewer, so the save failed in the browser with no message. The current user is now set as the reviewer, and a failed save writes its reason to the console. The Review queue, the feedback numbers and the run history now read saved reviews. Their queries filtered on `CreatedAt`, a field that the feedback record does not have, so a reviewed item stayed in the queue.
