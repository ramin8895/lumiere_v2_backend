import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DbService } from '../db/db.service';

export interface UserRow {
  id: number;
  mobile: string;
  name: string | null;
  blocked: boolean;
  created_at: Date;
  last_login_at: Date | null;
}

/** All SQL for accounts: users, OTP challenges, sessions, favorites, reviews, ratings, alerts. */
@Injectable()
export class AccountsRepository {
  constructor(private readonly db: DbService) {}

  // ------------------------------------------------------------------ otp
  lastChallenge(mobile: string) {
    return this.db.one<{ created_at: Date }>('select created_at from otp_challenge where mobile = $1 order by id desc limit 1', [mobile]);
  }
  async countChallenges(by: 'mobile' | 'ip_hash', value: string, minutes: number): Promise<number> {
    const col = by === 'mobile' ? 'mobile' : 'ip_hash';
    const r = await this.db.one<{ n: number }>(
      `select count(*)::int as n from otp_challenge where ${col} = $1 and created_at > now() - ($2 || ' minutes')::interval`, [value, String(minutes)]);
    return r?.n ?? 0;
  }
  createChallenge(mobile: string, codeHash: string, ipHash: string | null, ttlSeconds: number) {
    return this.db.one<{ id: number }>(
      `insert into otp_challenge(mobile, code_hash, ip_hash, expires_at) values ($1,$2,$3, now() + ($4 || ' seconds')::interval) returning id`,
      [mobile, codeHash, ipHash, String(ttlSeconds)]);
  }
  deleteChallenge(id: number) {
    return this.db.query('delete from otp_challenge where id = $1', [id]);
  }
  /** latest live challenge; the attempt counter is bumped atomically so parallel guesses cannot exceed the cap */
  takeAttempt(mobile: string, maxAttempts: number) {
    return this.db.one<{ id: number; code_hash: string; attempts: number }>(
      `update otp_challenge set attempts = attempts + 1
       where id = (select id from otp_challenge where mobile = $1 and consumed_at is null and expires_at > now() order by id desc limit 1)
         and attempts < $2
       returning id, code_hash, attempts`, [mobile, maxAttempts]);
  }
  /** true only for the request that actually consumed it */
  async consumeChallenge(id: number): Promise<boolean> {
    const r = await this.db.query('update otp_challenge set consumed_at = now() where id = $1 and consumed_at is null returning id', [id]);
    return r.length === 1;
  }
  purgeStale() {
    return Promise.all([
      this.db.query(`delete from otp_challenge where created_at < now() - interval '2 days'`),
      this.db.query('delete from user_session where expires_at < now()'),
    ]);
  }

  // ---------------------------------------------------------------- users
  userByMobile(mobile: string) {
    return this.db.one<UserRow>('select * from app_user where mobile = $1', [mobile]);
  }
  userById(id: number) {
    return this.db.one<UserRow>('select * from app_user where id = $1', [id]);
  }
  upsertUserLogin(mobile: string, name: string | null) {
    return this.db.one<UserRow>(
      `insert into app_user(mobile, name, last_login_at) values ($1,$2, now())
       on conflict (mobile) do update set last_login_at = now(), name = coalesce(app_user.name, excluded.name)
       returning *`, [mobile, name]);
  }
  updateName(id: number, name: string | null) {
    return this.db.one<UserRow>('update app_user set name = $2 where id = $1 returning *', [id, name]);
  }
  deleteUser(id: number) {
    return this.db.tx(async (c) => {
      const affected = await this.db.query<{ catalog_product_id: number }>('select catalog_product_id from product_review where user_id = $1 and status = $2', [id, 'APPROVED'], c);
      const shops = await this.db.query<{ shop_id: number }>('select shop_id from shop_rating where user_id = $1', [id], c);
      await this.db.query('delete from app_user where id = $1', [id], c);
      for (const a of affected) await this.refreshProductRating(a.catalog_product_id, c);
      for (const s of shops) await this.refreshShopRating(s.shop_id, c);
    });
  }

  // ------------------------------------------------------------- sessions
  createSession(userId: number, tokenHash: string, userAgent: string | null, days: number) {
    return this.db.one<{ expires_at: Date }>(
      `insert into user_session(user_id, token_hash, user_agent, expires_at) values ($1,$2,$3, now() + ($4 || ' days')::interval) returning expires_at`,
      [userId, tokenHash, userAgent, String(days)]);
  }
  sessionUser(tokenHash: string) {
    return this.db.one<UserRow & { session_id: number; expires_at: Date }>(
      `select u.*, s.id as session_id, s.expires_at from user_session s join app_user u on u.id = s.user_id
       where s.token_hash = $1 and s.expires_at > now() and not u.blocked`, [tokenHash]);
  }
  touchSession(id: number) {
    return this.db.query(`update user_session set last_used_at = now() where id = $1 and last_used_at < now() - interval '1 hour'`, [id]);
  }
  deleteSession(tokenHash: string) {
    return this.db.query('delete from user_session where token_hash = $1', [tokenHash]);
  }
  deleteUserSessions(userId: number) {
    return this.db.query('delete from user_session where user_id = $1', [userId]);
  }

  // ------------------------------------------------------------ favorites
  favoriteIds(userId: number) {
    return this.db.query<{ catalog_product_id: number }>('select catalog_product_id from favorite where user_id = $1 order by created_at desc', [userId]);
  }
  /** visible products only, newest favorite first */
  favoriteCards(userId: number) {
    return this.db.query(
      `select cp.id, cp.slug, cp.title, cp.brand, cp.images->>0 as image, cp.offer_count, cp.price_min, cp.price_max, cp.in_stock, cp.specs, cp.category_id,
              cp.rating_avg, cp.rating_count
       from favorite f join catalog_product cp on cp.id = f.catalog_product_id
       where f.user_id = $1 and cp.status = 'ACTIVE' and cp.offer_count > 0 order by f.created_at desc limit 200`, [userId]);
  }
  countFavorites(userId: number) {
    return this.db.one<{ n: number }>('select count(*)::int as n from favorite where user_id = $1', [userId]);
  }
  addFavorite(userId: number, productId: number) {
    return this.db.query('insert into favorite(user_id, catalog_product_id) values ($1,$2) on conflict do nothing', [userId, productId]);
  }
  removeFavorite(userId: number, productId: number) {
    return this.db.query('delete from favorite where user_id = $1 and catalog_product_id = $2', [userId, productId]);
  }
  productVisible(productId: number) {
    return this.db.one<{ id: number; price_min: number | null }>(
      `select id, price_min from catalog_product where id = $1 and status = 'ACTIVE' and offer_count > 0`, [productId]);
  }

  // -------------------------------------------------------------- reviews
  userReview(userId: number, productId: number) {
    return this.db.one('select id, rating, body, status, created_at from product_review where user_id = $1 and catalog_product_id = $2', [userId, productId]);
  }
  upsertReview(userId: number, productId: number, rating: number, body: string | null, status: 'PENDING' | 'APPROVED') {
    return this.db.one(
      `insert into product_review(user_id, catalog_product_id, rating, body, status, moderated_at)
       values ($1,$2,$3,$4,$5, case when $5 = 'APPROVED' then now() end)
       on conflict (user_id, catalog_product_id) do update
         set rating = excluded.rating, body = excluded.body, status = excluded.status, updated_at = now(), moderated_at = excluded.moderated_at
       returning id, rating, body, status`, [userId, productId, rating, body, status]);
  }
  deleteUserReview(userId: number, productId: number) {
    return this.db.query('delete from product_review where user_id = $1 and catalog_product_id = $2', [userId, productId]);
  }
  approvedReviews(productId: number, limit: number, offset: number) {
    return this.db.query(
      `select r.id, r.rating, r.body, r.created_at, coalesce(nullif(u.name, ''), 'کاربر') as author
       from product_review r join app_user u on u.id = r.user_id
       where r.catalog_product_id = $1 and r.status = 'APPROVED' and r.body is not null
       order by r.created_at desc limit $2 offset $3`, [productId, limit, offset]);
  }
  ratingBreakdown(productId: number) {
    return this.db.query<{ rating: number; n: number }>(
      `select rating, count(*)::int as n from product_review where catalog_product_id = $1 and status = 'APPROVED' group by rating`, [productId]);
  }
  productRating(productId: number) {
    return this.db.one<{ rating_avg: number; rating_count: number }>('select rating_avg, rating_count from catalog_product where id = $1', [productId]);
  }
  async refreshProductRating(productId: number, q?: PoolClient) {
    await this.db.query(
      `update catalog_product cp set
         rating_avg = coalesce((select round(avg(rating)::numeric, 2) from product_review where catalog_product_id = cp.id and status = 'APPROVED'), 0),
         rating_count = (select count(*)::int from product_review where catalog_product_id = cp.id and status = 'APPROVED')
       where cp.id = $1`, [productId], q);
  }

  // ---------------------------------------------------------- shop rating
  shopBySlug(slug: string) {
    return this.db.one<{ id: number }>('select id from shop where slug = $1 and eligible', [slug]);
  }
  userShopRating(userId: number, shopId: number) {
    return this.db.one<{ rating: number }>('select rating from shop_rating where user_id = $1 and shop_id = $2', [userId, shopId]);
  }
  setShopRating(userId: number, shopId: number, rating: number) {
    return this.db.tx(async (c) => {
      await this.db.query(
        `insert into shop_rating(user_id, shop_id, rating) values ($1,$2,$3)
         on conflict (user_id, shop_id) do update set rating = excluded.rating, updated_at = now()`, [userId, shopId, rating], c);
      await this.refreshShopRating(shopId, c);
    });
  }
  async refreshShopRating(shopId: number, q?: PoolClient) {
    await this.db.query(
      `update shop s set
         user_rating_avg = coalesce((select round(avg(rating)::numeric, 2) from shop_rating where shop_id = s.id), 0),
         user_rating_count = (select count(*)::int from shop_rating where shop_id = s.id)
       where s.id = $1`, [shopId], q);
  }

  // --------------------------------------------------------------- alerts
  userAlerts(userId: number) {
    return this.db.query(
      `select a.id, a.catalog_product_id as product_id, a.target_price, a.base_price, a.active, a.last_notified_at,
              cp.title, cp.slug, cp.images->>0 as image, cp.price_min
       from price_alert a join catalog_product cp on cp.id = a.catalog_product_id where a.user_id = $1 order by a.created_at desc`, [userId]);
  }
  userAlert(userId: number, productId: number) {
    return this.db.one<{ id: number; target_price: number | null; base_price: number; active: boolean }>(
      'select id, target_price, base_price, active from price_alert where user_id = $1 and catalog_product_id = $2', [userId, productId]);
  }
  countActiveAlerts(userId: number) {
    return this.db.one<{ n: number }>('select count(*)::int as n from price_alert where user_id = $1 and active', [userId]);
  }
  upsertAlert(userId: number, productId: number, target: number | null, base: number) {
    return this.db.one(
      `insert into price_alert(user_id, catalog_product_id, target_price, base_price) values ($1,$2,$3,$4)
       on conflict (user_id, catalog_product_id) do update set target_price = excluded.target_price, base_price = excluded.base_price, active = true
       returning id, target_price, base_price, active`, [userId, productId, target, base]);
  }
  deleteAlert(userId: number, productId: number) {
    return this.db.query('delete from price_alert where user_id = $1 and catalog_product_id = $2', [userId, productId]);
  }
  /** active alerts whose condition is met right now (cooldown: one message per 24h per alert) */
  dueAlerts(limit: number) {
    return this.db.query<{ id: number; target_price: number | null; user_id: number; mobile: string; product_id: number; title: string; price_min: number }>(
      `select a.id, a.target_price, a.user_id, u.mobile, cp.id as product_id, cp.title, cp.price_min
       from price_alert a join app_user u on u.id = a.user_id and not u.blocked
       join catalog_product cp on cp.id = a.catalog_product_id and cp.status = 'ACTIVE' and cp.offer_count > 0 and cp.in_stock and cp.price_min is not null
       where a.active and (a.last_notified_at is null or a.last_notified_at < now() - interval '24 hours')
         and ((a.target_price is not null and cp.price_min <= a.target_price) or (a.target_price is null and cp.price_min < a.base_price))
       order by a.id limit $1`, [limit]);
  }
  /** target alerts are one-shot; "any drop" alerts re-arm at the new, lower price */
  markNotified(id: number, price: number, oneShot: boolean) {
    return this.db.query(
      `update price_alert set last_notified_at = now(), base_price = $2, active = case when $3 then false else active end where id = $1`, [id, price, oneShot]);
  }
  /** alerts re-arm upward too, otherwise "any drop" would compare against a stale low base */
  rebaseAlerts() {
    return this.db.query(`update price_alert a set base_price = cp.price_min from catalog_product cp
      where cp.id = a.catalog_product_id and a.active and a.target_price is null and cp.price_min is not null and cp.price_min > a.base_price`);
  }

  // ---------------------------------------------------------------- admin
  adminUsers(q: string | undefined, limit: number, offset: number) {
    const params: unknown[] = [limit, offset];
    let where = '';
    if (q) { params.push(`%${q}%`); where = `where u.mobile like $3 or u.name ilike $3`; }
    return this.db.query(
      `select u.id, u.mobile, u.name, u.blocked, u.created_at, u.last_login_at,
              (select count(*)::int from favorite f where f.user_id = u.id) as favorites,
              (select count(*)::int from product_review r where r.user_id = u.id) as reviews,
              (select count(*)::int from price_alert a where a.user_id = u.id and a.active) as alerts,
              (select count(*)::int from user_session s where s.user_id = u.id and s.expires_at > now()) as sessions
       from app_user u ${where} order by u.id desc limit $1 offset $2`, params);
  }
  async adminUsersTotal(q: string | undefined): Promise<number> {
    const r = q
      ? await this.db.one<{ n: number }>('select count(*)::int as n from app_user u where u.mobile like $1 or u.name ilike $1', [`%${q}%`])
      : await this.db.one<{ n: number }>('select count(*)::int as n from app_user');
    return r?.n ?? 0;
  }
  setBlocked(id: number, blocked: boolean) {
    return this.db.one<UserRow>('update app_user set blocked = $2 where id = $1 returning *', [id, blocked]);
  }
  adminReviews(status: string, limit: number, offset: number) {
    return this.db.query(
      `select r.id, r.catalog_product_id as product_id, cp.title as product_title, r.rating, r.body, r.status, r.created_at,
              u.id as user_id, u.mobile, u.name
       from product_review r join catalog_product cp on cp.id = r.catalog_product_id join app_user u on u.id = r.user_id
       where r.status = $1 and r.body is not null order by r.created_at desc limit $2 offset $3`, [status, limit, offset]);
  }
  async adminReviewsTotal(status: string): Promise<number> {
    const r = await this.db.one<{ n: number }>('select count(*)::int as n from product_review where status = $1 and body is not null', [status]);
    return r?.n ?? 0;
  }
  async moderate(id: number, status: 'APPROVED' | 'REJECTED' | 'DELETE'): Promise<boolean> {
    return this.db.tx(async (c) => {
      const row = await this.db.one<{ catalog_product_id: number }>('select catalog_product_id from product_review where id = $1 for update', [id], c);
      if (!row) return false;
      if (status === 'DELETE') await this.db.query('delete from product_review where id = $1', [id], c);
      else await this.db.query('update product_review set status = $2, moderated_at = now() where id = $1', [id, status], c);
      await this.refreshProductRating(row.catalog_product_id, c);
      return true;
    });
  }
}
