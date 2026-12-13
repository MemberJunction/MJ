import { describe, it, expect } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseTestDriver } from '@memberjunction/testing-engine';
// Importing the testing CLI entrypoint must statically load @memberjunction/computer-use-engine
// so @RegisterClass(BaseTestDriver, 'ComputerUseTestDriver') fires without NODE_OPTIONS bootstrap.
import '../index';

describe('ComputerUseTestDriver CLI auto-registration', () => {
    it('registers ComputerUseTestDriver in ClassFactory on CLI import', () => {
        const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseTestDriver>(
            BaseTestDriver,
            'ComputerUseTestDriver'
        );
        expect(driver).toBeDefined();
        expect(driver?.constructor.name).toBe('ComputerUseTestDriver');
    });
});
