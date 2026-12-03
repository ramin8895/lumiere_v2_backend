import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Put, Patch, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { UserRow } from './accounts.repository';
import { AccountService } from './account.service';
import { AuthService } from './auth.service';
import { AlertDto, RatingDto, RequestCodeDto, ReviewDto, UpdateMeDto, VerifyCodeDto } from './dto/account.dto';
import { AuthedRequest, CurrentUser, UserGuard } from './user.guard';

/** The visitor's address is forwarded by lumiere-web (the only caller, over loopback). */
const clientIp = (req: Request) => String(req.headers['x-client-ip'] ?? req.ip ?? '').split(',')[0].trim();

@Controller('account')
export class AccountController {
  constructor(private readonly auth: AuthService, private readonly svc: AccountService) {}

  @Post('otp/request') @HttpCode(200)
  requestCode(@Body() d: RequestCodeDto, @Req() req: Request) { return this.auth.requestCode(d.mobile, clientIp(req)); }

  @Post('otp/verify') @HttpCode(200)
  verify(@Body() d: VerifyCodeDto, @Req() req: Request) {
    return this.auth.verifyCode(d.mobile, d.code, d.name, String(req.headers['x-client-ua'] ?? '') || null);
  }

  @UseGuards(UserGuard) @Post('logout') @HttpCode(200)
  async logout(@Req() req: AuthedRequest) { await this.auth.logout(req.token); return { ok: true }; }

  @UseGuards(UserGuard) @Get('me') me(@CurrentUser() u: UserRow) { return this.svc.me(u); }
  @UseGuards(UserGuard) @Patch('me') rename(@CurrentUser() u: UserRow, @Body() d: UpdateMeDto) { return this.svc.rename(u, d.name); }
  @UseGuards(UserGuard) @Delete('me') deleteMe(@CurrentUser() u: UserRow) { return this.svc.deleteAccount(u); }

  @UseGuards(UserGuard) @Get('favorites') favorites(@CurrentUser() u: UserRow) { return this.svc.favorites(u); }
  @UseGuards(UserGuard) @Get('favorites/ids') favoriteIds(@CurrentUser() u: UserRow) { return this.svc.favoriteIds(u); }
  @UseGuards(UserGuard) @Put('favorites/:id')
  addFavorite(@CurrentUser() u: UserRow, @Param('id', ParseIntPipe) id: number) { return this.svc.addFavorite(u, id); }
  @UseGuards(UserGuard) @Delete('favorites/:id')
  removeFavorite(@CurrentUser() u: UserRow, @Param('id', ParseIntPipe) id: number) { return this.svc.removeFavorite(u, id); }

  @UseGuards(UserGuard) @Get('products/:id/state')
  productState(@CurrentUser() u: UserRow, @Param('id', ParseIntPipe) id: number) { return this.svc.productState(u, id); }
  @UseGuards(UserGuard) @Put('products/:id/review')
  review(@CurrentUser() u: UserRow, @Param('id', ParseIntPipe) id: number, @Body() d: ReviewDto) { return this.svc.review(u, id, d.rating, d.body); }
  @UseGuards(UserGuard) @Delete('products/:id/review')
  deleteReview(@CurrentUser() u: UserRow, @Param('id', ParseIntPipe) id: number) { return this.svc.deleteReview(u, id); }

  @UseGuards(UserGuard) @Get('shops/:slug/rating')
  myShopRating(@CurrentUser() u: UserRow, @Param('slug') slug: string) { return this.svc.myShopRating(u, slug); }
  @UseGuards(UserGuard) @Put('shops/:slug/rating')
  rateShop(@CurrentUser() u: UserRow, @Param('slug') slug: string, @Body() d: RatingDto) { return this.svc.rateShop(u, slug, d.rating); }

  @UseGuards(UserGuard) @Get('alerts') alerts(@CurrentUser() u: UserRow) { return this.svc.alerts(u); }
  @UseGuards(UserGuard) @Put('products/:id/alert')
  setAlert(@CurrentUser() u: UserRow, @Param('id', ParseIntPipe) id: number, @Body() d: AlertDto) { return this.svc.setAlert(u, id, d.targetPrice); }
  @UseGuards(UserGuard) @Delete('products/:id/alert')
  removeAlert(@CurrentUser() u: UserRow, @Param('id', ParseIntPipe) id: number) { return this.svc.removeAlert(u, id); }
}
