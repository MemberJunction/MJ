---
"@memberjunction/core": minor
"@memberjunction/actions-bizapps-social": minor
---

Fix Buffer GraphQL social actions (`BufferCreatePostAction` required `schedulingType`, bounded HTTP 429 retry loop in `BufferBaseAction.executeGraphQL`, `HttpError.Data` preservation in error formatting) and align all 8 Buffer action metadata entries in `metadata/actions/.biz-apps-social.json` with their GraphQL implementations.
