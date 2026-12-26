import { parentPort, workerData } from 'node:worker_threads';
import { env, LogLevel, PreTrainedModel, PreTrainedTokenizer, Tensor } from '@huggingface/transformers';
import { DecodeGLiNERLogits, GLiNERInputs, type GLiNERInput } from './GLiNERInference.js';
import type { GLiNERModelOptions, GLiNERPrediction, GLiNERWorkerRequest, GLiNERWorkerResponse } from './WorkerProtocol.js';

const options: GLiNERModelOptions = workerData;
const defaultModel = 'onnx-community/gliner_small-v2.1';
// Pin the graph and tokenizer together. Custom local model directories supply their own revision.
const defaultRevision = '8142fb00740ccea973e64b1272949ff48653df5e';
env.logLevel = LogLevel.NONE;
env.allowRemoteModels = !options.LocalFilesOnly;

async function loadModel() {
    const modelID = options.ModelID ?? defaultModel;
    const settings = {
        revision: options.Revision ?? (modelID === defaultModel ? defaultRevision : 'main'),
        cache_dir: options.CacheDir, local_files_only: options.LocalFilesOnly,
    };
    const tokenizer = await PreTrainedTokenizer.from_pretrained(modelID, settings);
    const model = await PreTrainedModel.from_pretrained(modelID, { ...settings, dtype: 'q8', device: 'cpu' });
    return { tokenizer, model };
}

let loading: ReturnType<typeof loadModel> | undefined;

function intTensor(data: number[], dims = [1, data.length]): Tensor {
    return new Tensor('int64', BigInt64Array.from(data.map(BigInt)), dims);
}

async function infer(model: PreTrainedModel, input: GLiNERInput, threshold: number): Promise<GLiNERPrediction[]> {
    const count = input.SpanMask.length;
    const output: Record<string, Tensor> = await model.forward({
        input_ids: intTensor(input.InputIDs),
        attention_mask: intTensor(input.InputIDs.map(() => 1)),
        words_mask: intTensor(input.WordsMask),
        text_lengths: intTensor([input.Words.length]),
        span_idx: intTensor(input.SpanIndices, [1, count, 2]),
        span_mask: new Tensor('bool', input.SpanMask, [1, count]),
    });
    try {
        const logits = output.logits;
        if (!(logits?.data instanceof Float32Array)) throw new Error('Missing GLiNER logits');
        return DecodeGLiNERLogits(input, logits.dims, logits.data, threshold);
    } finally {
        for (const tensor of Object.values(output)) tensor.dispose();
    }
}

async function run(request: GLiNERWorkerRequest): Promise<GLiNERPrediction[]> {
    loading ??= loadModel().catch(() => {
        loading = undefined;
        throw new Error('GLiNER model load failed');
    });
    const { tokenizer, model } = await loading;
    // A synthetic probe exercises the real tokenizer, encoder, and span head.
    const health = request.Kind === 'Health';
    const inputs = GLiNERInputs(
        health ? 'Hello' : request.Text,
        health ? ['person'] : request.Labels,
        word => tokenizer.encode(word, { add_special_tokens: false }),
        token => tokenizer.convert_tokens_to_ids(token)
    );
    const predictions: GLiNERPrediction[] = [];
    for (const input of inputs) {
        const spans = await infer(model, input, health ? 1 : request.ScoreThreshold);
        for (const span of spans) predictions.push(span);
    }
    return health ? [] : predictions;
}

parentPort?.on('message', async (request: GLiNERWorkerRequest) => {
    let response: GLiNERWorkerResponse;
    try {
        response = { ID: request.ID, Ok: true, Result: await run(request) };
    } catch {
        // Native errors can include token IDs, input content, model paths, or transport details.
        response = { ID: request.ID, Ok: false };
    }
    parentPort?.postMessage(response);
});
