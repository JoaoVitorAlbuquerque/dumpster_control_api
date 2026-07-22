import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';

import { RolesGuard } from './roles.guard';

function contextWithRole(role?: Role): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ role }),
    }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  let reflector: Reflector;
  let guard: RolesGuard;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new RolesGuard(reflector);
  });

  it('allows routes without @Roles metadata', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);

    expect(guard.canActivate(contextWithRole(Role.USER))).toBe(true);
  });

  it('rejects a USER on a staff-only route', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([Role.ADMIN, Role.OPERATOR]);

    expect(() => guard.canActivate(contextWithRole(Role.USER))).toThrow(
      ForbiddenException,
    );
  });

  it('allows an ADMIN on a staff-only route', () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue([Role.ADMIN, Role.OPERATOR]);

    expect(guard.canActivate(contextWithRole(Role.ADMIN))).toBe(true);
  });

  it('lets SUPER_ADMIN bypass every role restriction', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.ADMIN]);

    expect(guard.canActivate(contextWithRole(Role.SUPER_ADMIN))).toBe(true);
  });

  it('rejects a request with no role on a restricted route', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.ADMIN]);

    expect(() => guard.canActivate(contextWithRole(undefined))).toThrow(
      ForbiddenException,
    );
  });
});
