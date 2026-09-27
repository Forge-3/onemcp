import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import {
  buildRequest,
  connectMcp,
  importHar,
  importOpenApi,
  listAllTools,
  manifestFromMcpTools,
  parseManifestYaml,
  SafeHttpClient,
  safeFetch,
  validateManifest,
} from '@onemcp/connector-sdk';
import { z } from 'zod';
import { PlatformAdmin, Public, Session } from '../common/auth.guard.js';
import { ApiError } from '../common/http-error.js';
import { parseBody } from '../common/zod.js';
import type { SessionClaims } from '../identity/jwt.service.js';
import { CatalogAdminService } from './catalog.service.js';

const Import = z.object({
  kind: z.enum(['manifest', 'openapi', 'har', 'mcp']),
  content: z.string().min(2).max(5_000_000),
  provider: z
    .string()
    .regex(/^[a-z][a-z0-9_]{1,40}$/)
    .optional(),
  name: z.string().max(80).optional(),
  baseUrl: z.url().optional(),
});
const Approve = z.object({
  checklist: z.record(z.string(), z.boolean()),
  notes: z.string().max(2000).nullable().default(null),
});
const Reject = z.object({ notes: z.string().min(3).max(2000) });
const TestCall = z.object({
  capabilityId: z.string(),
  args: z.record(z.string(), z.unknown()).default({}),
  secret: z.string().max(4096).optional(),
});

/** Sandbox for Studio test calls: same SSRF guard as the gateway, small limits, no credentials by default. */
const sandbox = new SafeHttpClient({ userAgent: 'onemcp-studio-sandbox/0.1' });

@Controller('v1')
export class CatalogController {
  constructor(@Inject(CatalogAdminService) private readonly catalog: CatalogAdminService) {}

  @Public()
  @Get('catalog')
  catalogList() {
    return this.catalog.publishedCatalog();
  }

  @PlatformAdmin()
  @Get('admin/catalog/versions')
  versions(@Query('status') status?: string) {
    return this.catalog.versions(status);
  }

  @PlatformAdmin()
  @Get('admin/catalog/versions/:id')
  version(@Param('id') id: string) {
    return this.catalog.version(id);
  }

  /** Connector Studio input: manifest YAML/JSON, OpenAPI 3.x, or HAR → validated draft in `review`. */
  @PlatformAdmin()
  @Post('admin/catalog/import')
  async import(@Session() s: SessionClaims, @Body() body: unknown) {
    const b = parseBody(Import, body);
    let raw: unknown;
    let warnings: string[] = [];
    try {
      if (b.kind === 'manifest') raw = parseManifestYaml(b.content);
      else if (b.kind === 'mcp') {
        if (!b.provider)
          throw new ApiError('BAD_REQUEST', 'provider slug is required for imports.');
        const url = b.content.trim();
        const client = await connectMcp(url, {
          fetch: safeFetch(sandbox, {
            allowHosts: [new URL(url).hostname],
            timeoutMs: 15_000,
            maxBytes: 2_000_000,
          }),
        });
        const tools = await listAllTools(client);
        await client.close();
        const r = manifestFromMcpTools(tools, {
          url,
          provider: b.provider,
          ...(b.name ? { providerName: b.name } : {}),
        });
        raw = r.manifest;
        warnings = r.warnings;
      } else {
        const doc = JSON.parse(
          b.content.trim().startsWith('{')
            ? b.content
            : JSON.stringify(parseManifestYaml(b.content)),
        ) as Record<string, unknown>;
        if (!b.provider)
          throw new ApiError('BAD_REQUEST', 'provider slug is required for imports.');
        const r =
          b.kind === 'openapi'
            ? importOpenApi(doc, {
                provider: b.provider,
                ...(b.name ? { providerName: b.name } : {}),
                ...(b.baseUrl ? { baseUrl: b.baseUrl } : {}),
              })
            : importHar(doc, { provider: b.provider, ...(b.name ? { providerName: b.name } : {}) });
        raw = r.manifest;
        warnings = r.warnings;
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError('BAD_REQUEST', `Could not parse input: ${(e as Error).message}`);
    }
    const r = await this.catalog.submit(
      raw,
      `user:${s.userId}`,
      b.kind === 'manifest' ? 'studio' : b.kind,
    );
    if (!r.ok) return { ok: false, issues: r.issues, warnings, draft: raw };
    return { ...r, warnings };
  }

  /** Try a capability of a draft version in the sandbox (SSRF guard, allowlist, 5 s, 256 KB). */
  @PlatformAdmin()
  @Post('admin/catalog/versions/:id/test')
  async test(@Param('id') id: string, @Body() body: unknown) {
    const b = parseBody(TestCall, body);
    const v = await this.catalog.version(id);
    const parsed = validateManifest(v.manifest);
    if (!parsed.ok) throw new ApiError('BAD_REQUEST', 'Invalid manifest.');
    const cap = parsed.manifest.capabilities.find((c) => c.id === b.capabilityId);
    if (!cap) throw new ApiError('NOT_FOUND', 'Capability not in this version.');
    try {
      const req = buildRequest(
        parsed.manifest,
        cap,
        b.args,
        b.secret ? { secret: b.secret, mode: 'byok' } : null,
      );
      const res = await sandbox.request({
        ...req,
        allowHosts: parsed.manifest.egress.allow_hosts,
        timeoutMs: 5000,
        maxBytes: 256 * 1024,
      });
      const text = res.body.toString('utf8');
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      return {
        status: res.status,
        ms: Math.round(res.elapsedMs),
        bytes: res.body.length,
        json,
        text: json === null ? text.slice(0, 4000) : undefined,
      };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  @PlatformAdmin()
  @Post('admin/catalog/versions/:id/approve')
  approve(@Session() s: SessionClaims, @Param('id') id: string, @Body() body: unknown) {
    const b = parseBody(Approve, body);
    return this.catalog.approve(id, `user:${s.userId}`, b.checklist, b.notes);
  }

  @PlatformAdmin()
  @Post('admin/catalog/versions/:id/reject')
  reject(@Session() s: SessionClaims, @Param('id') id: string, @Body() body: unknown) {
    return this.catalog.reject(id, `user:${s.userId}`, parseBody(Reject, body).notes);
  }

  @PlatformAdmin()
  @Post('admin/catalog/connectors/:slug/deprecate')
  deprecate(@Param('slug') slug: string) {
    return this.catalog.deprecate(slug);
  }
}
