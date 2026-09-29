import { Body, Controller, Get, Inject, Param, Put, Query } from '@nestjs/common';
import { PlatformAdmin, Session } from '../common/auth.guard.js';
import { parseBody } from '../common/zod.js';
import type { SessionClaims } from '../identity/jwt.service.js';
import {
  AnalyticsService,
  GAP_STATUSES,
  GapTriage,
  type ApiGroupBy,
  type GapStatus,
} from './analytics.service.js';

const clampDays = (q?: string) => Math.min(Math.max(Math.trunc(Number(q)) || 30, 1), 90);
const clampLimit = (q: string | undefined, def: number) =>
  Math.min(Math.max(Math.trunc(Number(q)) || def, 1), 200);

/** Operator analytics (OMCP-1303): platform admins only. Contract: docs/analytics.md. */
@Controller('v1/admin/analytics')
export class AnalyticsController {
  constructor(@Inject(AnalyticsService) private readonly analytics: AnalyticsService) {}

  @PlatformAdmin()
  @Get('overview')
  overview(@Query('days') days?: string) {
    return this.analytics.overview(clampDays(days));
  }

  @PlatformAdmin()
  @Get('apis')
  apis(@Query('days') days?: string, @Query('groupBy') groupBy?: string) {
    const g: ApiGroupBy = groupBy === 'capability' || groupBy === 'tag' ? groupBy : 'provider';
    return this.analytics.apis(clampDays(days), g);
  }

  @PlatformAdmin()
  @Get('searches')
  searches(@Query('days') days?: string, @Query('limit') limit?: string) {
    return this.analytics.searches(clampDays(days), clampLimit(limit, 50));
  }

  /** `status` = comma-separated triage states to include; default `open,planned`. */
  @PlatformAdmin()
  @Get('gaps')
  gaps(
    @Query('days') days?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    const wanted = (status ?? 'open,planned')
      .split(',')
      .map((s) => s.trim())
      .filter((s): s is GapStatus => (GAP_STATUSES as readonly string[]).includes(s));
    return this.analytics.gaps(
      clampDays(days),
      wanted.length ? wanted : ['open', 'planned'],
      clampLimit(limit, 50),
    );
  }

  @PlatformAdmin()
  @Put('gaps/:id')
  triage(@Session() s: SessionClaims, @Param('id') id: string, @Body() body: unknown) {
    return this.analytics.triage(
      `user:${s.userId}`,
      decodeURIComponent(id),
      parseBody(GapTriage, body),
    );
  }
}
