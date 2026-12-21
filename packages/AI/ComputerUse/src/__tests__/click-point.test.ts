import { describe, it, expect } from 'vitest';
import { PickClickPosition, ClickPointSample } from '../browser/click-point.js';

function sample(x: number, y: number, onTarget: boolean, onNestedControl: boolean): ClickPointSample {
    return { X: x, Y: y, OnTarget: onTarget, OnNestedControl: onNestedControl };
}

describe('PickClickPosition', () => {
    it('keeps the default click point when the center is on the target itself', () => {
        expect(PickClickPosition([sample(600, 20, true, false), sample(300, 20, true, false)])).toBeUndefined();
    });

    it('moves off a nested control to the nearest free point of the target', () => {
        const samples = [
            sample(600, 20, true, true),
            sample(100, 20, true, false),
            sample(700, 20, true, false),
            sample(650, 20, true, true),
        ];
        expect(PickClickPosition(samples)).toEqual({ x: 700, y: 20 });
    });

    it('does not use a point that another element covers', () => {
        const samples = [sample(600, 20, true, true), sample(610, 20, false, false), sample(900, 20, true, false)];
        expect(PickClickPosition(samples)).toEqual({ x: 900, y: 20 });
    });

    it('keeps the default click point when no free point exists', () => {
        expect(PickClickPosition([sample(600, 20, true, true), sample(300, 20, true, true)])).toBeUndefined();
        expect(PickClickPosition([])).toBeUndefined();
    });
});
