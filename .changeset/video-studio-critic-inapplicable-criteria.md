---
"@memberjunction/core": minor
"@memberjunction/video-studio": minor
---

Video Studio Critic now scores rubric criteria that cannot apply to a production from the spec instead of from the model: `generated-assets-are-honest-and-disclosed` when the film has no generated assets, and `sound-is-in-sync-with-the-picture` when Render would produce a silent film (no narration, music or sound effects). Such a criterion is recorded as `NotApplicable` under the `ExcludeAndRedistribute` policy and as a full pass under any other, and defects reported against it are dropped, so a film with no generated imagery can no longer fail Gate G5 on a model `Partial`. The Critic prompt lists the inapplicable criteria and requires concrete evidence for `Partial` or `Miss`.
