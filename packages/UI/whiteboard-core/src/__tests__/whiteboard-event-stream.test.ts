import { describe, it, expect, vi } from 'vitest';
import { WhiteboardEventStream } from '../event-stream.js';

describe('WhiteboardEventStream', () => {
  it('treats duplicate registrations of the same function independently (matching RxJS Subject)', () => {
    const stream = new WhiteboardEventStream<number>();
    let calls = 0;
    const listener = (): void => {
      calls++;
    };

    const unsub1 = stream.Subscribe(listener);
    const unsub2 = stream.Subscribe(listener);

    stream.Emit(1);
    expect(calls).toBe(2);

    unsub1();
    stream.Emit(2);
    expect(calls).toBe(3);

    unsub2();
    stream.Emit(3);
    expect(calls).toBe(3);
  });

  it('does not invoke a listener that was unsubscribed mid-emit', () => {
    const stream = new WhiteboardEventStream<string>();
    const received: string[] = [];
    let unsubSecond: (() => void) | null = null;

    stream.Subscribe((v) => {
      received.push(`first:${v}`);
      unsubSecond?.();
    });
    unsubSecond = stream.Subscribe((v) => {
      received.push(`second:${v}`);
    });

    stream.Emit('hello');
    expect(received).toEqual(['first:hello']);
  });

  it('isolates subscriber errors so downstream listeners still receive the emission', () => {
    const stream = new WhiteboardEventStream<string>();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const received: string[] = [];

    stream.Subscribe(() => {
      throw new Error('boom');
    });
    stream.Subscribe((v) => received.push(v));

    stream.Emit('ok');
    expect(received).toEqual(['ok']);
    expect(errSpy).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });
});
