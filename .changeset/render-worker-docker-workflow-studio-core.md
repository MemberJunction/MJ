---
'@memberjunction/video-studio-render-worker': patch
---

Fix the RenderWorker Docker image build. It now copies and builds `@memberjunction/workflow-studio-core`, which `@memberjunction/artifacts-core` depends on.
