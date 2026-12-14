import { describe, expect, it } from 'vitest';
import { CheckInputSensitivityMatrix, RunGateG4InputSensitivity } from '../catalog/index.js';
import type { SurfaceInputProps } from '../core/index.js';

describe('Gate G4 single-input sensitivity', () => {
  it('verifies every prop axis on ComputeSurfaceProps and ComputeRowProps causes an observable delta', () => {
    const result = RunGateG4InputSensitivity();
    expect(result.Violations).toEqual([]);
    expect(result.Passed).toBe(true);
  });

  it('flags an inert prop in negative regression verification', () => {
    const inertStub = (_input: SurfaceInputProps): string => '{"fixed":true}';
    const inert = CheckInputSensitivityMatrix<SurfaceInputProps>({
      Baseline: {},
      Probes: [
        { Label: 'Surface.Level=elevated', Input: { Level: 'elevated' } },
        { Label: 'Surface.Tone=plum', Input: { Tone: 'plum' } },
      ],
      Evaluate: inertStub,
    });
    expect(inert).toEqual(['Surface.Level=elevated', 'Surface.Tone=plum']);
  });
});
