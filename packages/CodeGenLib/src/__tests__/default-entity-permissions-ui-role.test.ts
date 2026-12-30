import { describe, expect, it } from "vitest";
import { DEFAULT_CODEGEN_CONFIG } from "../Config/config";

describe("default entity permissions", () => {
  it("omits the implicit UI CanRead grant from DEFAULT_CODEGEN_CONFIG", () => {
    const permissions = DEFAULT_CODEGEN_CONFIG.newEntityDefaults?.PermissionDefaults?.Permissions ?? [];
    expect(permissions.map(p => p.RoleName)).toEqual(["Developer", "Integration"]);
    expect(permissions.some(p => p.RoleName === "UI")).toBe(false);
  });
});
