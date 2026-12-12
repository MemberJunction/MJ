import { describe, it, expect } from 'vitest';
import { BaseRESTIntegrationConnector, type RESTAuthContext, type RESTResponse } from '../BaseRESTIntegrationConnector';
import { ConnectorRunRecorder } from '../ConnectorRunRecorder';

type Reply = RESTResponse | Error;

/** A connector whose transport returns the given replies in order. */
class TestConnector extends BaseRESTIntegrationConnector {
    public Replies: Reply[] = [];

    protected async MakeHTTPRequest(): Promise<RESTResponse> {
        const reply = this.Replies.shift();
        if (!reply) throw new Error('no reply left');
        if (reply instanceof Error) throw reply;
        return reply;
    }

    /** Calls the transport in the way that subclass code does. */
    public Call(url: string, method = 'GET'): Promise<RESTResponse> {
        return this.MakeHTTPRequest({} as RESTAuthContext, url, method, {});
    }
}

const ok: RESTResponse = { Status: 200, Body: {}, Headers: {} };

function connectorWithRecorder(replies: Reply[]) {
    const connector = new TestConnector();
    connector.Replies = replies;
    const recorder = new ConnectorRunRecorder();
    connector.AttachRunRecorder(recorder);
    return { connector, recorder };
}

describe('BaseRESTIntegrationConnector.AttachRunRecorder', () => {
    it('records the status of each HTTP call and returns the response unchanged', async () => {
        const { connector, recorder } = connectorWithRecorder([ok, { Status: 404, Body: null, Headers: {} }]);

        expect(await connector.Call('https://api.test/a')).toBe(ok);
        await connector.Call('https://api.test/b');

        const http = recorder.BuildSummary().Http;
        expect(http.Calls).toBe(2);
        expect(http.StatusCodes).toEqual({ '200': 1, '404': 1 });
        expect(http.ResponseTimeP50Ms).toBeGreaterThanOrEqual(0);
    });

    it('records a Retry-After header on the response', async () => {
        const { connector, recorder } = connectorWithRecorder([
            { Status: 429, Body: null, Headers: { 'retry-after': '2' } },
        ]);
        await connector.Call('https://api.test/a');

        const http = recorder.BuildSummary().Http;
        expect(http.RateLimitHits).toBe(1);
        expect(http.RetryAfterSeen).toBe(1);
    });

    it('counts a call as a retry when the same request failed immediately before', async () => {
        const { connector, recorder } = connectorWithRecorder([
            { Status: 503, Body: null, Headers: {} }, ok, ok,
        ]);
        await connector.Call('https://api.test/a');
        await connector.Call('https://api.test/a');
        await connector.Call('https://api.test/a');

        expect(recorder.BuildSummary().Http.Retries).toBe(1);
    });

    it('records a call that throws with status 0 and throws the same error', async () => {
        const failure = new Error('socket hang up');
        const { connector, recorder } = connectorWithRecorder([failure, ok]);

        await expect(connector.Call('https://api.test/a')).rejects.toBe(failure);
        await connector.Call('https://api.test/a');

        const http = recorder.BuildSummary().Http;
        expect(http.StatusCodes).toEqual({ '0': 1, '200': 1 });
        expect(http.Retries).toBe(1);
    });

    it('sends calls to the recorder that was attached last', async () => {
        const { connector, recorder } = connectorWithRecorder([ok, ok]);
        await connector.Call('https://api.test/a');
        const second = new ConnectorRunRecorder();
        connector.AttachRunRecorder(second);
        await connector.Call('https://api.test/b');

        expect(recorder.BuildSummary().Http.Calls).toBe(1);
        expect(second.BuildSummary().Http.Calls).toBe(1);
    });
});
