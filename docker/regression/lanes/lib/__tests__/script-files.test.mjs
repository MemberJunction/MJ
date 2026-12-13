import { describe, it, expect } from 'vitest';
import { ScriptFileRef, SetScriptReference, RemoveScriptReference, PickScript, SameScript } from '../script-files.mjs';

const WITH = `{
  "fields": {
    "Name": "T003 - Navigation",
    "Configuration": {
      "scoringWeights": {
        "goal-completion": 0.6
      },
      "ReplayScript": "@file:regression/scripts/t003-navigation.json"
    },
    "Status": "Active"
  }
}
`;
const WITHOUT = `{
  "fields": {
    "Name": "T003 - Navigation",
    "Configuration": {
      "scoringWeights": {
        "goal-completion": 0.6
      }
    },
    "Status": "Active"
  }
}
`;

describe('ScriptFileRef', () => {
    it('is the lowercase kebab form of the test name in the scripts folder', () => {
        expect(ScriptFileRef('T156 - Form Studio: Duplicate (v2)')).toBe('regression/scripts/t156-form-studio-duplicate-v2.json');
    });
});

describe('SetScriptReference', () => {
    it('adds the reference as the last key of Configuration and changes no other text', () => {
        expect(SetScriptReference(WITHOUT, 'regression/scripts/t003-navigation.json')).toBe(WITH);
    });

    it('returns the text unchanged when the reference is already there', () => {
        expect(SetScriptReference(WITH, 'regression/scripts/t003-navigation.json')).toBe(WITH);
    });

    it('replaces a different reference', () => {
        const text = SetScriptReference(WITH, 'regression/scripts/other.json');
        expect(JSON.parse(text).fields.Configuration.ReplayScript).toBe('@file:regression/scripts/other.json');
        expect(text.split('\n').length).toBe(WITH.split('\n').length);
    });

    it('inserts literal dollar sequences without regex replacement expansion', () => {
        const text = SetScriptReference(WITH, 'regression/scripts/$&-cost.json');
        expect(JSON.parse(text).fields.Configuration.ReplayScript).toBe('@file:regression/scripts/$&-cost.json');
    });

    it('gives valid JSON when Configuration is empty', () => {
        const text = SetScriptReference('{\n  "fields": {\n    "Configuration": {},\n    "Status": "Active"\n  }\n}\n', 'regression/scripts/a.json');
        expect(JSON.parse(text).fields.Configuration).toEqual({ ReplayScript: '@file:regression/scripts/a.json' });
    });
});

describe('RemoveScriptReference', () => {
    it('removes the reference and changes no other text', () => {
        expect(RemoveScriptReference(WITH)).toBe(WITHOUT);
    });

    it('returns the text unchanged when there is no reference', () => {
        expect(RemoveScriptReference(WITHOUT)).toBe(WITHOUT);
    });
});

describe('PickScript', () => {
    it('prefers the pending script', () => {
        expect(PickScript({ Name: 'T1', Script: '{"Steps":[1]}', Pending: '{"Steps":[2]}' })).toEqual({ Steps: [2] });
    });

    it('uses the script when there is no pending script', () => {
        expect(PickScript({ Name: 'T1', Script: '{"Steps":[1]}', Pending: null })).toEqual({ Steps: [1] });
    });

    it('returns undefined when the test has no script', () => {
        expect(PickScript({ Name: 'T1', Script: null, Pending: null })).toBeUndefined();
    });
});

describe('SameScript', () => {
    it('is true for the same content with keys in a different order', () => {
        expect(SameScript({ a: 1, b: [{ c: 2, d: 3 }] }, { b: [{ d: 3, c: 2 }], a: 1 })).toBe(true);
    });

    it('is false when a step differs', () => {
        expect(SameScript({ Steps: [{ a: 1 }] }, { Steps: [{ a: 2 }] })).toBe(false);
    });

    it('is false when one side is missing', () => {
        expect(SameScript(undefined, { Steps: [] })).toBe(false);
    });
});
