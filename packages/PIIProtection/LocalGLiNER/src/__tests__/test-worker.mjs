// Exercise Node's real structured clone, postMessage, error, and exit paths without loading a model.
import { parentPort, threadId } from 'node:worker_threads';

parentPort.on('message', ({ ID, Kind, Text, Labels }) => {
    if (Text === 'crash') throw new Error('secret text in a native error');
    if (Text === 'hang') return;
    if (Text === 'error') {
        parentPort.postMessage({ ID, Ok: false, Error: 'secret text' });
        return;
    }
    const result = [];
    if (Kind === 'Extract') {
        const start = Text.indexOf('Ada');
        if (start >= 0) {
            for (const label of Labels) {
                result.push({ Start: start, End: start + 3, Score: start === 0 ? 0.95 : 0.8, Label: label });
            }
            result.push({ Start: start, End: start + 3, Score: 1, Label: 'irrelevant' });
        } else {
            result.push({ Start: 0, End: threadId, Score: 0.8, Label: Text });
        }
    }
    setTimeout(() => parentPort.postMessage({ ID, Ok: true, Result: result }), Text === 'slow' ? 30 : 0);
});
