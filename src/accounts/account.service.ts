import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { AccountsRepository, UserRow } from './accounts.repository';
import { publicUser } from './auth.service';

const MAX_FAVORITES = 500;
const MAX_ALERTS = 20;

@Injectable()
export class AccountService {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig, private readonly repo: AccountsRepository) {}

  private async visibleProduct(id: number) {
    const p = await this.repo.productVisible(id);
    if (!p) throw new NotFoundException('محصول پیدا نشد.');
    return p;
  }

  me(u: UserRow) { return { user: publicUser(u) }; }
  async rename(u: UserRow, name: string) {
    return { user: publicUser((await this.repo.updateName(u.id, name.trim() || null))!) };
  }
  async deleteAccount(u: UserRow) { await this.repo.deleteUser(u.id); return { deleted: true }; }

  // ------------------------------------------------------------ favorites
  async favoriteIds(u: UserRow) { return { ids: (await this.repo.favoriteIds(u.id)).map((r) => r.catalog_product_id) }; }
  async favorites(u: UserRow) { return { items: await this.repo.favoriteCards(u.id) }; }
  async addFavorite(u: UserRow, productId: number) {
    await this.visibleProduct(productId);
    if (((await this.repo.countFavorites(u.id))?.n ?? 0) >= MAX_FAVORITES) throw new ConflictException('تعداد ذخیره‌ها به سقف رسیده است.');
    await this.repo.addFavorite(u.id, productId);
    return { favorite: true };
  }
  async removeFavorite(u: UserRow, productId: number) { await this.repo.removeFavorite(u.id, productId); return { favorite: false }; }

  // -------------------------------------------------------------- reviews
  /** state for one product page: is it saved, my review, my alert */
  async productState(u: UserRow, productId: number) {
    const [fav, review, alert] = await Promise.all([
      this.repo.favoriteIds(u.id), this.repo.userReview(u.id, productId), this.repo.userAlert(u.id, productId),
    ]);
    return {
      favorite: fav.some((f) => f.catalog_product_id === productId),
      review: review ?? null,
      alert: alert && alert.active ? { targetPrice: alert.target_price, basePrice: alert.base_price } : null,
    };
  }

  /** text reviews wait for admin approval; a bare star rating has nothing to moderate and is published at once */
  async review(u: UserRow, productId: number, rating: number, rawBody?: string) {
    await this.visibleProduct(productId);
    const body = rawBody?.trim().replace(/\s+\n/g, '\n') || null;
    if (body && body.length < 10) throw new BadRequestException('متن نظر باید حداقل ۱۰ نویسه باشد.');
    const status = body ? 'PENDING' : 'APPROVED';
    const row = await this.repo.upsertReview(u.id, productId, rating, body, status);
    await this.repo.refreshProductRating(productId);
    return { review: row, pendingApproval: status === 'PENDING' };
  }
  async deleteReview(u: UserRow, productId: number) {
    await this.repo.deleteUserReview(u.id, productId);
    await this.repo.refreshProductRating(productId);
    return { deleted: true };
  }

  async publicReviews(productId: number, limit: number, offset: number) {
    const p = await this.visibleProduct(productId);
    const [items, breakdown, agg] = await Promise.all([
      this.repo.approvedReviews(productId, limit, offset), this.repo.ratingBreakdown(productId), this.repo.productRating(p.id),
    ]);
    const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const b of breakdown) dist[b.rating] = b.n;
    return { ratingAvg: agg?.rating_avg ?? 0, ratingCount: agg?.rating_count ?? 0, distribution: dist, items };
  }

  // ---------------------------------------------------------- shop rating
  async rateShop(u: UserRow, slug: string, rating: number) {
    const shop = await this.repo.shopBySlug(slug);
    if (!shop) throw new NotFoundException('فروشگاه پیدا نشد.');
    await this.repo.setShopRating(u.id, shop.id, rating);
    return { rating };
  }
  async myShopRating(u: UserRow, slug: string) {
    const shop = await this.repo.shopBySlug(slug);
    if (!shop) throw new NotFoundException('فروشگاه پیدا نشد.');
    return { rating: (await this.repo.userShopRating(u.id, shop.id))?.rating ?? null };
  }

  // --------------------------------------------------------------- alerts
  async alerts(u: UserRow) { return { items: await this.repo.userAlerts(u.id) }; }
  async setAlert(u: UserRow, productId: number, targetPrice?: number) {
    const p = await this.visibleProduct(productId);
    if (p.price_min == null) throw new BadRequestException('این محصول قیمت مشخصی ندارد.');
    if (targetPrice !== undefined && targetPrice >= p.price_min) {
      throw new BadRequestException('قیمت هدف باید کمتر از قیمت فعلی باشد.');
    }
    const existing = await this.repo.userAlert(u.id, productId);
    if (!existing?.active && ((await this.repo.countActiveAlerts(u.id))?.n ?? 0) >= MAX_ALERTS) {
      throw new ConflictException(`حداکثر ${MAX_ALERTS} هشدار فعال می‌توانید داشته باشید.`);
    }
    return { alert: await this.repo.upsertAlert(u.id, productId, targetPrice ?? null, p.price_min) };
  }
  async removeAlert(u: UserRow, productId: number) { await this.repo.deleteAlert(u.id, productId); return { deleted: true }; }
}
