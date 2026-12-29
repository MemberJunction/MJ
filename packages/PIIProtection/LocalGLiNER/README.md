# @memberjunction/pii-local-gliner

Run zero-shot PII span extraction on a Node.js worker thread. Inference stays local. The package entry point loads without a model or native inference runtime. Install the optional `@huggingface/transformers` dependency to run the worker.

```ts
import { PIIProtectionEngine } from '@memberjunction/pii-protection';
import { LocalGLiNEROnnxPIIDetector } from '@memberjunction/pii-local-gliner';

const detector = new LocalGLiNEROnnxPIIDetector({
    ModelID: '/opt/models/gliner_small-v2.1',
    LocalFilesOnly: true,
});
try {
    if (!(await detector.HealthCheck())) throw new Error('Local GLiNER unavailable');
    const engine = new PIIProtectionEngine({ Stage2Model: detector });
    const result = await engine.Redact('Ada Lovelace joined the team', {
        EntityTypes: ['PERSON', 'CUSTOM:employee number'],
        EnableStage2: 'Always',
        Stage2FailureMode: 'FailClosed',
    });
} finally {
    await detector.Dispose();
}
```

With no options, first use fetches the tokenizer and quantized weights of [onnx-community/gliner_small-v2.1](https://huggingface.co/onnx-community/gliner_small-v2.1/tree/8142fb00740ccea973e64b1272949ff48653df5e). `Revision` and `CacheDir` control artifact selection and caching. For offline hosts, pre-stage `config.json`, `tokenizer.json`, `tokenizer_config.json` and `onnx/model_quantized.onnx` in a trusted directory and set `LocalFilesOnly: true`. A replacement checkpoint must match the [v2.1 span model](https://huggingface.co/onnx-community/gliner_small-v2.1/blob/main/gliner_config.json) and its six-input ONNX graph.

Reuse one detector across requests. `HealthCheck` warms the model with a synthetic probe. Set `TimeoutMs` above the expected cold load time (default 60 seconds). Core can impose a tighter per-call deadline. The worker releases its model after five idle minutes (`IdleTtlMs`). `Dispose()` permanently stops it and rejects pending calls. Three worker crashes in one minute open the circuit until the oldest crash expires. `WorkerScriptPath` is a trusted executable path for packaged workers or tests. Never accept it from a request.

`ChunkChars` defaults to 1,500 UTF-16 code units with `OverlapChars` of 200. Long inputs use overlapping windows at whitespace where possible. The worker also windows dense text within model token limits. An individual word or label prompt too large to encode fails the request. Equal type and offset predictions retain the highest score. The core engine applies allowlists and overlap arbitration.

The detector supports extraction only. If a policy also requires candidate verification on structured input, core applies the configured failure mode. Keep a verification-capable model for those policies. The unit suite uses a lightweight worker and synthetic logits. It downloads no model artifacts.
