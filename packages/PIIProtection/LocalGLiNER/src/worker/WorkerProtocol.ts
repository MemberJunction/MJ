/** Model artifacts are loaded only by the worker, once per worker lifetime. */
export interface GLiNERModelOptions {
    ModelID?: string;
    Revision?: string;
    CacheDir?: string;
    LocalFilesOnly?: boolean;
}

/** Offsets in UTF-16 code units relative to the chunk. Never echo source text. */
export interface GLiNERPrediction {
    Start: number;
    End: number;
    Score: number;
    Label: string;
}

export type GLiNERWorkerCall =
    | { Kind: 'Health' }
    | { Kind: 'Extract'; Text: string; Labels: readonly string[]; ScoreThreshold: number };

export type GLiNERWorkerRequest = GLiNERWorkerCall & { ID: number };

export type GLiNERWorkerResponse =
    | { ID: number; Ok: true; Result: GLiNERPrediction[] }
    | { ID: number; Ok: false };
