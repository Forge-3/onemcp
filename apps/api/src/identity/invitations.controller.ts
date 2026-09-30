import { Body, Controller, Get, Inject, Post, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Public } from '../common/auth.guard.js';
import { parseBody } from '../common/zod.js';
import { InvitationsService } from './invitations.service.js';

const Accept = z.object({
  // No min length: an empty token gets the same answer as any other wrong one.
  token: z.string().max(200),
  password: z.string().min(8).max(200).optional(),
  name: z.string().trim().min(1).max(100).optional(),
});

/** Public endpoints behind the link in the invitation e-mail (OMCP-809). The token is the credential. */
@Controller('v1/invitations')
export class InvitationsController {
  constructor(@Inject(InvitationsService) private readonly invitations: InvitationsService) {}

  @Public()
  @Get('preview')
  preview(@Query('token') token: string | undefined, @Req() req: FastifyRequest) {
    return this.invitations.preview(token ?? '', req.ip);
  }

  @Public()
  @Post('accept')
  accept(@Body() body: unknown, @Req() req: FastifyRequest) {
    const b = parseBody(Accept, body);
    return this.invitations.accept(b.token, { password: b.password, name: b.name }, req.ip);
  }
}
