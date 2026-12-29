import { describe, expect, it } from 'vitest';
import { LIGHT_COMMANDS } from '../light-commands.js';
import HarborExport from '../commands/harbor/export.js';

describe('mj harbor command wiring', () => {
    it('registers all harbor commands in LIGHT_COMMANDS in both space and colon spellings', () => {
        const requiredIds = [
            'harbor',
            'harbor usage',
            'harbor:usage',
            'harbor validate',
            'harbor:validate',
            'harbor import',
            'harbor:import',
            'harbor export',
            'harbor:export',
            'harbor reward',
            'harbor:reward',
        ];
        for (const id of requiredIds) {
            expect(LIGHT_COMMANDS.has(id), `Expected LIGHT_COMMANDS to include "${id}"`).toBe(true);
        }
    });

    it('documents non-empty directory refusal and mapping-only export behavior on HarborExport', () => {
        expect(HarborExport.description).toMatch(/new or empty/i);
        expect(HarborExport.description).toMatch(/does not carry original bundle files/i);
        expect(HarborExport.flags.out.description).toMatch(/non-empty.*refused/i);
    });
});
