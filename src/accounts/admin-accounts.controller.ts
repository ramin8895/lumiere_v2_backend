import { Body, Controller, Delete, Get, NotFoundException, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { HmacGuard } from '../common/hmac.guard';
import { AccountsRepository } from './accounts.repository';
import { AdminReviewsQuery, AdminUsersQuery, BlockUserDto } from './dto/account.dto';

/** Users and review moderation for the NexCart admin panel (HMAC, via nexcart-api's /admin/lumiere proxy). */
@Controller('admin')
@UseGuards(HmacGuard)
export class AdminAccountsController {
  constructor(private readonly repo: AccountsRepository) {}

  @Get('users')
  async users(@Query() q: AdminUsersQuery) {
    const [items, total] = await Promise.all([this.repo.adminUsers(q.q, q.limit!, q.offset!), this.repo.adminUsersTotal(q.q)]);
    return { items, total };
  }

  /** blocking also ends every session, so the user is logged out at once */
  @Patch('users/:id')
  async block(@Param('id', ParseIntPipe) id: number, @Body() d: BlockUserDto) {
    const u = await this.repo.setBlocked(id, d.blocked);
    if (!u) throw new NotFoundException();
    if (d.blocked) await this.repo.deleteUserSessions(id);
    return { id: u.id, blocked: u.blocked };
  }

  @Delete('users/:id')
  async remove(@Param('id', ParseIntPipe) id: number) {
    if (!(await this.repo.userById(id))) throw new NotFoundException();
    await this.repo.deleteUser(id);
    return { deleted: true };
  }

  @Get('reviews')
  async reviews(@Query() q: AdminReviewsQuery) {
    const [items, total] = await Promise.all([this.repo.adminReviews(q.status!, q.limit!, q.offset!), this.repo.adminReviewsTotal(q.status!)]);
    return { items, total };
  }

  @Post('reviews/:id/approve') approve(@Param('id', ParseIntPipe) id: number) { return this.moderate(id, 'APPROVED'); }
  @Post('reviews/:id/reject') reject(@Param('id', ParseIntPipe) id: number) { return this.moderate(id, 'REJECTED'); }
  @Delete('reviews/:id') deleteReview(@Param('id', ParseIntPipe) id: number) { return this.moderate(id, 'DELETE'); }

  private async moderate(id: number, status: 'APPROVED' | 'REJECTED' | 'DELETE') {
    if (!(await this.repo.moderate(id, status))) throw new NotFoundException();
    return { id, status };
  }
}
