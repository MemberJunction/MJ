/**
 * Unit tests for the ComponentRegistry package.
 * Tests: config schema validation and loadConfig behavior.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockSearch } = vi.hoisted(() => {
  const defaultConfig = {
    databaseSettings: { connectionTimeout: 5000, requestTimeout: 10000 },
    dbHost: 'localhost',
    dbDatabase: 'TestDB',
    dbPort: 1433,
    dbUsername: 'admin',
    dbPassword: 'secret',
    dbTrustServerCertificate: false,
    mjCoreSchema: '__mj',
  };
  const mockSearch = vi.fn().mockReturnValue({
    config: defaultConfig,
    filepath: '/default/mj.config.cjs',
    isEmpty: false,
  });
  return { mockSearch };
});

vi.mock('dotenv', () => ({
  default: { config: vi.fn() },
}));

vi.mock('cosmiconfig', () => ({
  cosmiconfigSync: vi.fn().mockReturnValue({
    search: mockSearch,
  }),
}));

vi.mock('@memberjunction/core', () => ({
  LogError: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Import after mocks
// ---------------------------------------------------------------------------

import { LogError } from '@memberjunction/core';
import { LoadConfig, type ConfigInfo, type ComponentRegistrySettings } from '../config';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('loadConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should throw when config file not found', () => {
    mockSearch.mockReturnValue(null);
    expect(() => LoadConfig()).toThrow('Config file not found.');
  });

  it('should throw when config file is empty', () => {
    mockSearch.mockReturnValue({ config: {}, filepath: '/mj.config.cjs', isEmpty: true });
    expect(() => LoadConfig()).toThrow('is empty or does not exist');
  });

  it('should parse a valid config', () => {
    mockSearch.mockReturnValue({
      config: {
        databaseSettings: { connectionTimeout: 5000, requestTimeout: 10000 },
        dbHost: 'db.example.com',
        dbDatabase: 'TestDB',
        dbPort: 1433,
        dbUsername: 'admin',
        dbPassword: 'secret',
        dbTrustServerCertificate: false,
        mjCoreSchema: '__mj',
      },
      filepath: '/mj.config.cjs',
      isEmpty: false,
    });

    const config = LoadConfig();
    expect(config.dbHost).toBe('db.example.com');
    expect(config.dbDatabase).toBe('TestDB');
    expect(config.dbUsername).toBe('admin');
    expect(config.mjCoreSchema).toBe('__mj');
  });

  it('should parse componentRegistrySettings when present', () => {
    mockSearch.mockReturnValue({
      config: {
        databaseSettings: { connectionTimeout: 5000, requestTimeout: 10000 },
        dbHost: 'localhost',
        dbDatabase: 'TestDB',
        dbPort: 1433,
        dbUsername: 'admin',
        dbPassword: 'secret',
        mjCoreSchema: '__mj',
        componentRegistrySettings: {
          port: 3300,
          enableRegistry: true,
          requireAuth: true,
          corsOrigins: ['http://localhost:4200'],
        },
      },
      filepath: '/mj.config.cjs',
      isEmpty: false,
    });

    const config = LoadConfig();
    expect(config.componentRegistrySettings).toBeDefined();
    expect(config.componentRegistrySettings!.port).toBe(3300);
    expect(config.componentRegistrySettings!.enableRegistry).toBe(true);
    expect(config.componentRegistrySettings!.requireAuth).toBe(true);
    expect(config.componentRegistrySettings!.corsOrigins).toEqual(['http://localhost:4200']);
  });

  it('should transform dbTrustServerCertificate boolean to Y/N', () => {
    mockSearch.mockReturnValue({
      config: {
        databaseSettings: { connectionTimeout: 5000, requestTimeout: 10000 },
        dbHost: 'localhost',
        dbDatabase: 'TestDB',
        dbPort: 1433,
        dbUsername: 'admin',
        dbPassword: 'secret',
        dbTrustServerCertificate: true,
        mjCoreSchema: '__mj',
      },
      filepath: '/mj.config.cjs',
      isEmpty: false,
    });

    const config = LoadConfig();
    expect(config.dbTrustServerCertificate).toBe('Y');
  });

  describe('dbTrustServerCertificate parsing', () => {
    function loadWithTrustSetting(value?: boolean | string): ConfigInfo {
      const config: Record<string, unknown> = {
        databaseSettings: { connectionTimeout: 5000, requestTimeout: 10000 },
        dbDatabase: 'TestDB',
        dbUsername: 'admin',
        dbPassword: 'secret',
        mjCoreSchema: '__mj',
      };
      if (value !== undefined) {
        config.dbTrustServerCertificate = value;
      }
      mockSearch.mockReturnValue({ config, filepath: '/mj.config.cjs', isEmpty: false });
      return LoadConfig();
    }

    it("defaults to 'N' when the setting is unset", () => {
      expect(loadWithTrustSetting().dbTrustServerCertificate).toBe('N');
    });

    it("defaults to 'N' when the setting is blank", () => {
      expect(loadWithTrustSetting('  ').dbTrustServerCertificate).toBe('N');
    });

    it.each([
      ['N', 'N'],
      ['false', 'N'],
      ['0', 'N'],
      ['Y', 'Y'],
      ['true', 'Y'],
      ['1', 'Y'],
    ])("parses the string '%s' as '%s'", (raw, expected) => {
      expect(loadWithTrustSetting(raw).dbTrustServerCertificate).toBe(expected);
    });

    it('reports a value that is not a recognised boolean as a config error', () => {
      const config = loadWithTrustSetting('sometimes');
      expect(config).toBeUndefined();
      expect(LogError).toHaveBeenCalledWith('Error parsing config file', null, expect.stringContaining('dbTrustServerCertificate'));
    });
  });
});
