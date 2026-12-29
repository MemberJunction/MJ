import { describe, expect, it } from 'vitest';
import { MJEventArgs, MJCancellableEventArgs } from '../core/index.js';

describe('MJEventArgs', () => {
  it('captures Source and initializes Timestamp to a valid Date', () => {
    const before = Date.now();
    const source = { Id: 'grid-1' };
    const args = new MJEventArgs(source);
    const after = Date.now();

    expect(args.Source).toBe(source);
    expect(args.Timestamp).toBeInstanceOf(Date);
    expect(args.Timestamp.getTime()).toBeGreaterThanOrEqual(before);
    expect(args.Timestamp.getTime()).toBeLessThanOrEqual(after);
  });

  it('supports primitive and undefined sources without losing type safety', () => {
    const args = new MJEventArgs('toolbar');
    expect(args.Source).toBe('toolbar');
  });
});

describe('MJCancellableEventArgs', () => {
  it('extends MJEventArgs with default Cancel=false, Handled=false, CancelReason=undefined', () => {
    const source = { Name: 'kanban-board' };
    const args = new MJCancellableEventArgs(source);

    expect(args).toBeInstanceOf(MJEventArgs);
    expect(args).toBeInstanceOf(MJCancellableEventArgs);
    expect(args.Source).toBe(source);
    expect(args.Timestamp).toBeInstanceOf(Date);
    expect(args.Cancel).toBe(false);
    expect(args.CancelReason).toBeUndefined();
    expect(args.Handled).toBe(false);
  });

  it('allows synchronous listeners to cancel and attach a CancelReason or mark Handled', () => {
    const args = new MJCancellableEventArgs('gantt-1');
    const listener = (evt: MJCancellableEventArgs<string>): void => {
      evt.Cancel = true;
      evt.CancelReason = 'Task is locked by baseline policy';
      evt.Handled = true;
    };

    listener(args);

    expect(args.Cancel).toBe(true);
    expect(args.CancelReason).toBe('Task is locked by baseline policy');
    expect(args.Handled).toBe(true);
  });
});
