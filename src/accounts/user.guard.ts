import { CanActivate, createParamDecorator, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { AccountsRepository, UserRow } from './accounts.repository';
import { AuthService } from './auth.service';

export type AuthedRequest = Request & { user: UserRow; token: string };

export function bearer(req: Request): string | null {
  const h = req.headers.authorization;
  return h && h.startsWith('Bearer ') ? h.slice(7).trim() || null : null;
}

/** Bearer-token auth for /api/account/*. Called by lumiere-web only (loopback); the browser never sees this API. */
@Injectable()
export class UserGuard implements CanActivate {
  constructor(private readonly repo: AccountsRepository) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = bearer(req);
    if (!token) throw new UnauthorizedException('ابتدا وارد شوید.');
    const row = await this.repo.sessionUser(AuthService.hashToken(token));
    if (!row) throw new UnauthorizedException('نشست منقضی شده است. دوباره وارد شوید.');
    void this.repo.touchSession(row.session_id).catch(() => undefined);
    req.user = row;
    req.token = token;
    return true;
  }
}

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): UserRow => ctx.switchToHttp().getRequest<AuthedRequest>().user);
