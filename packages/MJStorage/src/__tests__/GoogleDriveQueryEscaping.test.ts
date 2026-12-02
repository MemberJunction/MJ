/**
 * Drive query escaping (CodeQL js/double-escaping): every value spliced into a Drive `q` string
 * is escaped once, backslashes before quotes.
 */
import { describe, expect, it, vi } from 'vitest';
import { GoogleDriveFileStorage } from '../drivers/GoogleDriveFileStorage';

type DriveCalls = {
  create: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  list: ReturnType<typeof vi.fn>;
};

/** A driver with a fake Drive client installed, plus the calls it received. */
function driverWithFakeDrive(): { driver: GoogleDriveFileStorage; calls: DriveCalls } {
  const driver = new GoogleDriveFileStorage();
  const calls: DriveCalls = {
    create: vi.fn(async () => ({ data: { id: 'file-1' } })),
    update: vi.fn(async () => ({ data: { id: 'file-1' } })),
    // Empty lists: every path lookup misses, so lookups walk the create path.
    list: vi.fn(async () => ({ data: { files: [] } })),
  };
  (driver as unknown as { _drive: unknown })._drive = {
    files: {
      create: calls.create,
      update: calls.update,
      list: calls.list,
      get: vi.fn(async () => ({ data: {} })),
    },
  };
  return { driver, calls };
}

describe('Drive query escaping (CodeQL js/double-escaping)', () => {
  const escape = (driver: GoogleDriveFileStorage, value: string): string =>
    (driver as unknown as { _escapeQuery(q: string): string })._escapeQuery(value);

  it('escapes a quote with exactly one backslash', () => {
    expect(escape(new GoogleDriveFileStorage(), "O'Brien")).toBe("O\\'Brien");
  });

  it('escapes backslashes before quotes', () => {
    expect(escape(new GoogleDriveFileStorage(), "a\\b'c")).toBe("a\\\\b\\'c");
  });

  it('escapes backslashes in path lookups too', async () => {
    const { driver, calls } = driverWithFakeDrive();
    const getItem = (driver as unknown as { _getItemByPath(p: string): Promise<unknown> })._getItemByPath.bind(driver);
    await getItem("dir\\x/it's.txt").catch(() => undefined);
    const queries = calls.list.mock.calls.map((c) => (c[0] as { q: string }).q);
    expect(queries[0]).toContain("name = 'dir\\\\x'");
  });

  const listQueries = (calls: DriveCalls): string[] => calls.list.mock.calls.map((c) => (c[0] as { q: string }).q);

  it('escapes folder names when PutObject creates the parent folders', async () => {
    const { driver, calls } = driverWithFakeDrive();
    await driver.PutObject("it's/file.txt", Buffer.from('x'), 'text/plain');
    expect(listQueries(calls).some((q) => q.includes("name = 'it\\'s' and"))).toBe(true);
    expect(listQueries(calls).some((q) => q.includes("name = 'it's'"))).toBe(false);
  });

  it('escapes folder names when CreateDirectory walks its parents', async () => {
    const { driver, calls } = driverWithFakeDrive();
    await driver.CreateDirectory("it's/sub/");
    expect(listQueries(calls).some((q) => q.includes("name = 'it\\'s' and"))).toBe(true);
    expect(listQueries(calls).some((q) => q.includes("name = 'it's'"))).toBe(false);
  });

  it('escapes file type and provider-specific values in SearchFiles', async () => {
    const { driver, calls } = driverWithFakeDrive();
    await driver.SearchFiles('report', {
      fileTypes: ["application/x-o'brien"],
      providerSpecific: { description: "it's" },
    });
    const q = listQueries(calls)[0];
    expect(q).toContain("mimeType='application/x-o\\'brien'");
    expect(q).toContain("description='it\\'s'");
  });
});
