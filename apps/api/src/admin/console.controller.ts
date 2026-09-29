import { Controller, Get, Inject, Query } from '@nestjs/common';
import { PlatformAdmin, Roles, Session } from '../common/auth.guard.js';
import type { SessionClaims } from '../identity/jwt.service.js';
import { ConsoleService, type ConsoleScope } from './console.service.js';

const clampDays = (q?: string) => Math.min(Math.max(Math.trunc(Number(q)) || 30, 1), 90);
const clampLimit = (q: string | undefined, def: number) =>
  Math.min(Math.max(Math.trunc(Number(q)) || def, 1), 200);
const flag = (q?: string) => q === '1' || q === 'true';

/**
 * Search console for agents (OMCP-1307). One implementation, two doors:
 * - `admin/console/*`: platform admins, everything;
 * - `developer/console/*`: owners and admins of an org, only the capabilities of connectors that org owns.
 * The scope comes from the session, never from a request parameter.
 */
@Controller('v1')
export class ConsoleController {
  constructor(@Inject(ConsoleService) private readonly console: ConsoleService) {}

  private owner(s: SessionClaims): ConsoleScope {
    return { kind: 'owner', orgId: s.orgId };
  }

  // ── platform admin: global
  @PlatformAdmin()
  @Get('admin/console/summary')
  adminSummary(@Query('days') days?: string) {
    return this.console.summary({ kind: 'all' }, clampDays(days));
  }

  @PlatformAdmin()
  @Get('admin/console/capabilities')
  adminCapabilities(@Query('days') days?: string, @Query('limit') limit?: string) {
    return this.console.capabilities({ kind: 'all' }, clampDays(days), clampLimit(limit, 100));
  }

  @PlatformAdmin()
  @Get('admin/console/queries')
  adminQueries(
    @Query('days') days?: string,
    @Query('capability') capability?: string,
    @Query('trending') trending?: string,
    @Query('limit') limit?: string,
  ) {
    return this.console.queries({ kind: 'all' }, clampDays(days), {
      ...(capability ? { capability } : {}),
      trending: flag(trending),
      limit: clampLimit(limit, 100),
    });
  }

  // ── API owner: only their own capabilities
  @Roles('owner', 'admin')
  @Get('developer/console/summary')
  ownerSummary(@Session() s: SessionClaims, @Query('days') days?: string) {
    return this.console.summary(this.owner(s), clampDays(days));
  }

  @Roles('owner', 'admin')
  @Get('developer/console/capabilities')
  ownerCapabilities(
    @Session() s: SessionClaims,
    @Query('days') days?: string,
    @Query('limit') limit?: string,
  ) {
    return this.console.capabilities(this.owner(s), clampDays(days), clampLimit(limit, 100));
  }

  @Roles('owner', 'admin')
  @Get('developer/console/queries')
  ownerQueries(
    @Session() s: SessionClaims,
    @Query('days') days?: string,
    @Query('capability') capability?: string,
    @Query('trending') trending?: string,
    @Query('limit') limit?: string,
  ) {
    return this.console.queries(this.owner(s), clampDays(days), {
      ...(capability ? { capability } : {}),
      trending: flag(trending),
      limit: clampLimit(limit, 100),
    });
  }
}
