import { expect, it, vi } from 'vitest';

type Reply = { Value?: { name: string }; Data?: { name: string }; Items?: Array<[string, { name: string }]> };

// Simulate an instrumentation library that installed its wrapper before the
// kernel was imported. Only observe messages sent on the test's own port.
const probe = vi.hoisted(() => {
    const original = MessagePort.prototype.postMessage;
    const state: { port?: MessagePort; seen: Reply[] } = { seen: [] };
    function wrapped(this: MessagePort, message: Reply): void {
        if (this === state.port) state.seen.push(message);
        Reflect.apply(original, this, arguments);
    }
    MessagePort.prototype.postMessage = wrapped;
    return { original, wrapped, state };
});

import { PostKernelHostMessage, WrapNativeMessagePortForKernel } from '../SharedTabKernelProtocol';
MessagePort.prototype.postMessage = probe.original;

it('isolates storage and view responses from a port wrapper installed before kernel startup', () => {
    const { port1, port2 } = new MessageChannel();
    try {
        probe.state.port = port1;
        MessagePort.prototype.postMessage = probe.wrapped;
        const port = WrapNativeMessagePortForKernel(port1);
        const value = { name: 'original' };
        const header = { RequestId: 'get', ScopeKey: 'scope' };
        PostKernelHostMessage(port, { ...header, Type: 'kernel_storage_response', Success: true, Value: value });
        PostKernelHostMessage(port, { ...header, Type: 'kernel_storage_response', Success: true, Items: [['a', value]] });
        PostKernelHostMessage(port, { ...header, Type: 'kernel_rv_acquire_ack', Outcome: 'l1_hit', Data: value });
        const [single, batch, view] = probe.state.seen;
        single.Value!.name = 'a';
        batch.Items![0][1].name = 'b';
        view.Data!.name = 'c';
        expect(value.name).toBe('original');
        expect(single.Value!.name).toBe('a');
        expect(batch.Items![0][1].name).toBe('b');
    } finally {
        MessagePort.prototype.postMessage = probe.original;
        probe.state.port = undefined;
        port1.close();
        port2.close();
    }
});
