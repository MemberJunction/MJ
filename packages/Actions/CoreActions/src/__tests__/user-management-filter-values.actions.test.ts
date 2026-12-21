/**
 * User-management actions validate UUID parameters before building RunView filters
 * and escape string filter values.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { runViewMock, userCacheStub } = vi.hoisted(() => ({
  runViewMock: vi.fn(),
  userCacheStub: { Users: [] as Array<{ Email?: string }> },
}));

vi.mock('@memberjunction/core', () => {
  class RunView {
    constructor(_p?: unknown) {}
    RunView(params: unknown) {
      return runViewMock(params);
    }
  }
  return {
    RunView,
    Metadata: { Provider: { ConfigData: { MJCoreSchemaName: '__mj' } } },
  };
});

vi.mock('@memberjunction/actions', () => ({
  BaseAction: class BaseAction {},
}));

vi.mock('@memberjunction/global', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memberjunction/global')>()),
  RegisterClass: () => (target: unknown) => target,
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
  UserCache: userCacheStub,
}));

vi.mock('../custom/crud/create-record.action', () => ({
  CreateRecordAction: class CreateRecordAction {
    async InternalRunAction() {
      return { Success: true, ResultCode: 'SUCCESS', Params: [] };
    }
  },
}));

import { CreateUserAction } from '../custom/user-management/create-user.action';
import { CreateEmployeeAction } from '../custom/user-management/create-employee.action';
import { CheckUserPermissionAction } from '../custom/user-management/check-user-permission.action';

const VALID_UUID = '11111111-2222-3333-4444-555555555555';
const MARKER = "' OR '1'='1";
const NOT_A_UUID = `${VALID_UUID}${MARKER}`;

function makeParams(inputs: Array<[string, unknown]>) {
  return {
    Params: inputs.map(([Name, Value]) => ({ Name, Type: 'Input', Value })),
    ContextUser: { ID: '99999999-8888-7777-6666-555555555555', Name: 'Test', Email: 'test@example.com', UserRoles: [] },
  };
}

function filters(): string[] {
  return runViewMock.mock.calls.map((c) => String((c[0] as { ExtraFilter?: string }).ExtraFilter ?? ''));
}

describe('user management action filter values', () => {
  beforeEach(() => {
    runViewMock.mockReset();
    runViewMock.mockResolvedValue({ Success: true, Results: [] });
    userCacheStub.Users = [];
  });

  describe('CreateUserAction', () => {
    it('refuses a non-UUID EmployeeID before calling RunView', async () => {
      const action = new CreateUserAction();
      const result = await action.InternalRunAction(
        makeParams([
          ['Email', 'alex@example.com'],
          ['FirstName', 'Alex'],
          ['LastName', 'Rivera'],
          ['EmployeeID', NOT_A_UUID],
        ]) as never,
      );

      expect(result).toMatchObject({ Success: false, ResultCode: 'INVALID_PARAMETER' });
      expect(runViewMock).not.toHaveBeenCalled();
    });
  });

  describe('CreateEmployeeAction', () => {
    it('refuses a non-UUID CompanyID before calling RunView', async () => {
      const action = new CreateEmployeeAction();
      const result = await action.InternalRunAction(
        makeParams([
          ['Email', 'alex@example.com'],
          ['FirstName', 'Alex'],
          ['LastName', 'Rivera'],
          ['CompanyID', NOT_A_UUID],
        ]) as never,
      );

      expect(result).toMatchObject({ Success: false, ResultCode: 'INVALID_PARAMETER' });
      expect(runViewMock).not.toHaveBeenCalled();
    });

    it('refuses a non-UUID SupervisorID before calling RunView', async () => {
      const action = new CreateEmployeeAction();
      const result = await action.InternalRunAction(
        makeParams([
          ['Email', 'alex@example.com'],
          ['FirstName', 'Alex'],
          ['LastName', 'Rivera'],
          ['CompanyID', VALID_UUID],
          ['SupervisorID', NOT_A_UUID],
        ]) as never,
      );

      expect(result).toMatchObject({ Success: false, ResultCode: 'INVALID_PARAMETER' });
      expect(runViewMock).not.toHaveBeenCalled();
    });

    it('escapes single quotes in Email when checking for duplicate employees', async () => {
      runViewMock.mockImplementation(async (p: { EntityName: string }) =>
        p.EntityName === 'MJ: Companies'
          ? { Success: true, Results: [{ ID: VALID_UUID }] }
          : { Success: true, Results: [] },
      );

      const action = new CreateEmployeeAction();
      await action.InternalRunAction(
        makeParams([
          ['Email', "o'reilly@example.com"],
          ['FirstName', 'Pat'],
          ['LastName', "O'Reilly"],
          ['CompanyID', VALID_UUID],
        ]) as never,
      );

      expect(filters()).toContain("Email='o''reilly@example.com'");
    });
  });

  describe('CheckUserPermissionAction', () => {
    it('refuses a non-UUID UserID before calling RunView', async () => {
      const action = new CheckUserPermissionAction();
      const result = await action.InternalRunAction(
        makeParams([
          ['PermissionType', 'Authorization'],
          ['PermissionName', 'Run Report'],
          ['UserID', NOT_A_UUID],
        ]) as never,
      );

      expect(result).toMatchObject({ Success: false, ResultCode: 'INVALID_PARAMETER' });
      expect(runViewMock).not.toHaveBeenCalled();
    });

    it('escapes single quotes in PermissionName when checking authorization roles', async () => {
      const action = new CheckUserPermissionAction();
      await action.InternalRunAction(
        makeParams([
          ['PermissionType', 'Authorization'],
          ['PermissionName', "Admin's Access"],
          ['UserID', VALID_UUID],
        ]) as never,
      );

      expect(runViewMock).toHaveBeenCalledTimes(1);
      expect(filters()[0]).toContain(`UserID='${VALID_UUID}'`);
      expect(filters()[0]).toContain("Name='Admin''s Access'");
    });
  });
});
