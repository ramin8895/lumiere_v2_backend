import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Server } from 'http';
import { DbService } from '../src/db/db.service';
import { AlertsService } from '../src/accounts/alerts.service';
import { SyncService } from '../src/sync/sync.service';
import { createApp, resetDb, signed } from './helpers';
import { merchant, MockState, product, startMockFeed } from './mock-feed';

describe('accounts: OTP login, favorites, reviews, ratings, alerts, admin (real Postgres)', () => {
  let app: INestApplication;
  let feed: Server;
  let db: DbService;
  const state: MockState = { merchants: [], products: {}, productRequests: [], failProducts: false, sms: [] };
  const http = () => request(app.getHttpServer());
  let pid: number;
  let shopSlug: string;

  let ipSeq = 0;
  async function login(mobile: string, name?: string): Promise<string> {
    // each test user gets a distinct mobile; clear the resend cooldown the way real time would
    await db.query('update otp_challenge set created_at = created_at - interval \'2 minutes\' where mobile = $1', [mobile]);
    await http().post('/api/account/otp/request').set('x-client-ip', `10.0.0.${++ipSeq}`).send({ mobile }).expect(200);
    const code = state.sms!.filter((m) => m.to === mobile).pop()!.code!;
    const res = await http().post('/api/account/otp/verify').send({ mobile, code, name }).expect(200);
    return res.body.token;
  }
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    await resetDb();
    const f = await startMockFeed(state);
    feed = f.server;
    app = await createApp(f.url);
    db = app.get(DbService);
    state.merchants = [merchant({ tenantId: 't1', name: 'یک', subdomain: 'one', storeUrl: 'https://one.nexcart.ir' })];
    state.products.t1 = [0, 1, 2, 3].map((i) => product({ id: `p${i}`, slug: `p${i}`, title: `کاور ${i}`, price: 500_000 + i, categoryPath: 'کاور',
      attributes: [{ name: 'جنس', value: 'سیلیکون' }, { name: 'رنگ', value: String(i) }] }));
    await app.get(SyncService).syncAll();
    const cat = (await signed(app, 'post', '/api/admin/categories').send({ name: 'کاور', slug: 'cover' }).expect(201)).body;
    const src = (await signed(app, 'get', '/api/admin/source-categories?mapped=false').expect(200)).body;
    await signed(app, 'post', '/api/admin/mappings').send({ sourceCategoryIds: src.map((s: any) => s.id), categoryId: cat.id }).expect(201);
    pid = (await http().get('/api/public/products').expect(200)).body.items[0].id;
    shopSlug = (await http().get('/api/public/shops').expect(200)).body[0].slug;
  });

  afterAll(async () => {
    await app.close();
    feed.close();
  });

  describe('OTP', () => {
    it('sends a code through the signed relay, rejects bad mobiles, enforces the resend cooldown', async () => {
      await http().post('/api/account/otp/request').send({ mobile: '12345' }).expect(400);
      await http().post('/api/account/otp/request').send({ mobile: '۰۹۱۲۰۰۰۰۰۰۱' }).expect(200);
      const sent = state.sms!.filter((m) => m.to === '09120000001');
      expect(sent).toHaveLength(1);
      expect(sent[0].code).toMatch(/^\d{6}$/);
      expect(sent[0].text).toContain(sent[0].code!);
      const again = await http().post('/api/account/otp/request').send({ mobile: '09120000001' }).expect(429);
      expect(again.body.retryAfter).toBeGreaterThan(0);
      expect(state.sms!.filter((m) => m.to === '09120000001')).toHaveLength(1);
    });

    it('the code is stored hashed, wrong codes are counted and lock the challenge after 5', async () => {
      const row = (await db.one<any>('select * from otp_challenge where mobile = $1', ['09120000001']))!;
      expect(row.code_hash).not.toContain(state.sms!.find((m) => m.to === '09120000001')!.code!);
      for (let i = 0; i < 5; i++) await http().post('/api/account/otp/verify').send({ mobile: '09120000001', code: '000000' }).expect(400);
      const real = state.sms!.find((m) => m.to === '09120000001')!.code!;
      await http().post('/api/account/otp/verify').send({ mobile: '09120000001', code: real }).expect(400); // locked
    });

    it('verifying creates the user and a 30-day token; the code is single use', async () => {
      const mobile = '09120000002';
      await http().post('/api/account/otp/request').send({ mobile }).expect(200);
      const code = state.sms!.find((m) => m.to === mobile)!.code!;
      const ok = await http().post('/api/account/otp/verify').send({ mobile, code, name: 'علی' }).expect(200);
      expect(ok.body.user).toMatchObject({ mobile, name: 'علی' });
      const days = (new Date(ok.body.expiresAt).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThanOrEqual(30);
      await http().post('/api/account/otp/verify').send({ mobile, code }).expect(400);
      const stored = (await db.one<any>('select token_hash from user_session limit 1'))!;
      expect(stored.token_hash).not.toBe(ok.body.token);
      await http().get('/api/account/me').set(auth(ok.body.token)).expect(200);
    });

    it('a failed SMS relay returns 502 and does not burn the user\'s quota', async () => {
      state.failSms = true;
      await http().post('/api/account/otp/request').send({ mobile: '09120000003' }).expect(502);
      state.failSms = false;
      expect(await db.query('select 1 from otp_challenge where mobile = $1', ['09120000003'])).toHaveLength(0);
      await http().post('/api/account/otp/request').send({ mobile: '09120000003' }).expect(200);
    });

    it('limits requests per mobile per hour', async () => {
      const mobile = '09120000004';
      for (let i = 0; i < 5; i++) {
        await db.query('update otp_challenge set created_at = created_at - interval \'2 minutes\' where mobile = $1', [mobile]);
        await http().post('/api/account/otp/request').send({ mobile }).expect(200);
      }
      await db.query('update otp_challenge set created_at = created_at - interval \'2 minutes\' where mobile = $1', [mobile]);
      await http().post('/api/account/otp/request').send({ mobile }).expect(429);
    });
  });

  describe('session', () => {
    it('rejects missing, wrong and expired tokens; logout revokes', async () => {
      await http().get('/api/account/me').expect(401);
      await http().get('/api/account/me').set(auth('nope')).expect(401);
      const t = await login('09120000010');
      await http().get('/api/account/me').set(auth(t)).expect(200);
      await db.query(`update user_session set expires_at = now() - interval '1 second'`);
      await http().get('/api/account/me').set(auth(t)).expect(401);
      const t2 = await login('09120000010');
      await http().post('/api/account/logout').set(auth(t2)).expect(200);
      await http().get('/api/account/me').set(auth(t2)).expect(401);
    });
  });

  describe('favorites', () => {
    it('adds, lists as cards, is idempotent, removes, and 404s for unknown products', async () => {
      const t = await login('09120000020');
      await http().put(`/api/account/favorites/${pid}`).set(auth(t)).expect(200);
      await http().put(`/api/account/favorites/${pid}`).set(auth(t)).expect(200);
      expect((await http().get('/api/account/favorites/ids').set(auth(t)).expect(200)).body.ids).toEqual([pid]);
      const cards = (await http().get('/api/account/favorites').set(auth(t)).expect(200)).body.items;
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({ id: pid });
      expect(cards[0].price_min).toBeGreaterThan(0);
      await http().put('/api/account/favorites/999999').set(auth(t)).expect(404);
      await http().delete(`/api/account/favorites/${pid}`).set(auth(t)).expect(200);
      expect((await http().get('/api/account/favorites/ids').set(auth(t))).body.ids).toEqual([]);
    });
    it('favorites are private to the user', async () => {
      const a = await login('09120000021');
      const b = await login('09120000022');
      await http().put(`/api/account/favorites/${pid}`).set(auth(a)).expect(200);
      expect((await http().get('/api/account/favorites/ids').set(auth(b))).body.ids).toEqual([]);
    });
  });

  describe('reviews', () => {
    it('a text review is held for approval; a bare rating is published and counted at once', async () => {
      const a = await login('09120000030', 'سارا');
      const b = await login('09120000031');
      const r1 = await http().put(`/api/account/products/${pid}/review`).set(auth(a)).send({ rating: 4, body: 'کیفیت عالی و ارسال سریع بود' }).expect(200);
      expect(r1.body).toMatchObject({ pendingApproval: true });
      await http().put(`/api/account/products/${pid}/review`).set(auth(b)).send({ rating: 2 }).expect(200);

      let pub = (await http().get(`/api/public/products/${pid}/reviews`).expect(200)).body;
      expect(pub.items).toHaveLength(0);                       // pending text is invisible
      expect(pub).toMatchObject({ ratingCount: 1, ratingAvg: 2 }); // the bare rating counts

      const queue = (await signed(app, 'get', '/api/admin/reviews?status=PENDING').expect(200)).body;
      expect(queue.total).toBe(1);
      expect(queue.items[0]).toMatchObject({ rating: 4, name: 'سارا', product_id: pid });
      await signed(app, 'post', `/api/admin/reviews/${queue.items[0].id}/approve`).expect(201);

      pub = (await http().get(`/api/public/products/${pid}/reviews`).expect(200)).body;
      expect(pub.items).toHaveLength(1);
      expect(pub.items[0]).toMatchObject({ author: 'سارا', rating: 4 });
      expect(pub).toMatchObject({ ratingCount: 2, ratingAvg: 3 });
      expect(pub.distribution).toMatchObject({ 2: 1, 4: 1 });
      expect(JSON.stringify(pub)).not.toContain('0912'); // never leak mobiles
      const detail = (await http().get(`/api/public/products/${pid}`).expect(200)).body;
      expect(detail).toMatchObject({ ratingAvg: 3, ratingCount: 2 });
    });

    it('editing an approved review sends it back to the queue; reject and delete update the average', async () => {
      const a = await login('09120000030');
      await http().put(`/api/account/products/${pid}/review`).set(auth(a)).send({ rating: 5, body: 'بعد از چند روز استفاده بهتر هم شد' }).expect(200);
      const queue = (await signed(app, 'get', '/api/admin/reviews?status=PENDING').expect(200)).body;
      expect(queue.total).toBe(1);
      await signed(app, 'post', `/api/admin/reviews/${queue.items[0].id}/reject`).expect(201);
      expect((await http().get(`/api/public/products/${pid}/reviews`)).body.items).toHaveLength(0);
      expect((await http().get(`/api/public/products/${pid}/reviews`)).body.ratingCount).toBe(1);
      const rejected = (await signed(app, 'get', '/api/admin/reviews?status=REJECTED').expect(200)).body;
      await signed(app, 'delete', `/api/admin/reviews/${rejected.items[0].id}`).expect(200);
      await signed(app, 'post', '/api/admin/reviews/999999/approve').expect(404);
    });

    it('validates rating range and text length; state endpoint shows my review', async () => {
      const a = await login('09120000032');
      await http().put(`/api/account/products/${pid}/review`).set(auth(a)).send({ rating: 6 }).expect(400);
      await http().put(`/api/account/products/${pid}/review`).set(auth(a)).send({ rating: 3, body: 'کوتاه' }).expect(400);
      await http().put(`/api/account/products/${pid}/review`).set(auth(a)).send({ rating: 3 }).expect(200);
      const st = (await http().get(`/api/account/products/${pid}/state`).set(auth(a)).expect(200)).body;
      expect(st).toMatchObject({ favorite: false, alert: null, review: { rating: 3 } });
    });
  });

  describe('shop rating', () => {
    it('one rating per user, updated in place, kept apart from the feed\'s own rating', async () => {
      const a = await login('09120000040');
      const b = await login('09120000041');
      await http().put(`/api/account/shops/${shopSlug}/rating`).set(auth(a)).send({ rating: 5 }).expect(200);
      await http().put(`/api/account/shops/${shopSlug}/rating`).set(auth(a)).send({ rating: 3 }).expect(200);
      await http().put(`/api/account/shops/${shopSlug}/rating`).set(auth(b)).send({ rating: 4 }).expect(200);
      const shop = (await http().get(`/api/public/shops/${shopSlug}`).expect(200)).body.shop;
      expect(shop).toMatchObject({ userRatingAvg: 3.5, userRatingCount: 2, ratingAvg: 4.5, ratingCount: 10 });
      expect((await http().get(`/api/account/shops/${shopSlug}/rating`).set(auth(a))).body.rating).toBe(3);
      await http().put('/api/account/shops/nope/rating').set(auth(a)).send({ rating: 3 }).expect(404);
      // a sync must not wipe the marketplace rating
      await app.get(SyncService).syncAll({ full: true });
      expect((await http().get(`/api/public/shops/${shopSlug}`)).body.shop.userRatingCount).toBe(2);
    });
  });

  describe('price alerts', () => {
    async function setPrice(price: number) {
      await db.query('update catalog_product set price_min = $2, in_stock = true where id = $1', [pid, price]);
    }

    it('"any drop" alert fires once when the price falls, then re-arms at the new price', async () => {
      const t = await login('09120000050');
      const cur = (await db.one<any>('select price_min from catalog_product where id = $1', [pid]))!.price_min;
      await http().put(`/api/account/products/${pid}/alert`).set(auth(t)).send({}).expect(200);
      const before = state.sms!.length;
      await app.get(AlertsService).process();
      expect(state.sms!.length).toBe(before);              // nothing dropped yet

      await setPrice(cur - 50_000);
      await app.get(AlertsService).process();
      const msg = state.sms!.slice(before).filter((m) => m.to === '09120000050');
      expect(msg).toHaveLength(1);
      expect(msg[0].text).toContain(`/p/${pid}`);
      expect(msg[0].code).toBeUndefined();

      await app.get(AlertsService).process();               // same price again: no second message (cooldown + base moved)
      expect(state.sms!.slice(before).filter((m) => m.to === '09120000050')).toHaveLength(1);
      await db.query(`update price_alert set last_notified_at = now() - interval '2 days'`);
      await app.get(AlertsService).process();
      expect(state.sms!.slice(before).filter((m) => m.to === '09120000050')).toHaveLength(1);
      await setPrice(cur);                                  // goes back up: re-based, not notified
      await app.get(AlertsService).process();
      expect(state.sms!.slice(before).filter((m) => m.to === '09120000050')).toHaveLength(1);
    });

    it('a target alert is one-shot; validation and limits', async () => {
      const t = await login('09120000051');
      await setPrice(500_000);
      await http().put(`/api/account/products/${pid}/alert`).set(auth(t)).send({ targetPrice: 600_000 }).expect(400); // not below current
      await http().put(`/api/account/products/${pid}/alert`).set(auth(t)).send({ targetPrice: 450_000 }).expect(200);
      const n = state.sms!.length;
      await setPrice(449_000);
      await app.get(AlertsService).process();
      expect(state.sms!.slice(n).filter((m) => m.to === '09120000051')).toHaveLength(1);
      expect((await db.one<any>('select active from price_alert where user_id = (select id from app_user where mobile = $1)', ['09120000051']))!.active).toBe(false);
      expect((await http().get('/api/account/alerts').set(auth(t)).expect(200)).body.items).toHaveLength(1);
      await http().delete(`/api/account/products/${pid}/alert`).set(auth(t)).expect(200);
      expect((await http().get('/api/account/alerts').set(auth(t))).body.items).toHaveLength(0);
    });

    it('a failed SMS leaves the alert armed for the next run', async () => {
      const t = await login('09120000052');
      await setPrice(500_000);
      await http().put(`/api/account/products/${pid}/alert`).set(auth(t)).send({ targetPrice: 400_000 }).expect(200);
      await setPrice(399_000);
      state.failSms = true;
      const r = await app.get(AlertsService).process();
      state.failSms = false;
      expect(r.failed).toBeGreaterThanOrEqual(1);
      const row = (await db.one<any>('select active from price_alert where user_id = (select id from app_user where mobile = $1)', ['09120000052']))!;
      expect(row.active).toBe(true);
      const n = state.sms!.length;
      await app.get(AlertsService).process();
      expect(state.sms!.length).toBeGreaterThan(n);
    });
  });

  describe('admin', () => {
    it('lists users with counters, searches, blocks (ending sessions) and unblocks', async () => {
      const t = await login('09120000060', 'رضا');
      await http().put(`/api/account/favorites/${pid}`).set(auth(t)).expect(200);
      await request(app.getHttpServer()).get('/api/admin/users').expect(401); // unsigned
      const list = (await signed(app, 'get', '/api/admin/users?q=0912000006').expect(200)).body;
      expect(list.total).toBe(1);
      expect(list.items[0]).toMatchObject({ mobile: '09120000060', name: 'رضا', favorites: 1, blocked: false });
      const id = list.items[0].id;
      await signed(app, 'patch', `/api/admin/users/${id}`).send({ blocked: true }).expect(200);
      await http().get('/api/account/me').set(auth(t)).expect(401);
      await db.query('update otp_challenge set created_at = created_at - interval \'2 minutes\' where mobile = $1', ['09120000060']);
      await http().post('/api/account/otp/request').send({ mobile: '09120000060' }).expect(403);
      await signed(app, 'patch', `/api/admin/users/${id}`).send({ blocked: false }).expect(200);
      await login('09120000060');
    });

    it('deleting a user removes their data and recalculates ratings', async () => {
      const t = await login('09120000061');
      await http().put(`/api/account/shops/${shopSlug}/rating`).set(auth(t)).send({ rating: 1 }).expect(200);
      const before = (await http().get(`/api/public/shops/${shopSlug}`)).body.shop.userRatingCount;
      const id = (await db.one<any>('select id from app_user where mobile = $1', ['09120000061']))!.id;
      await signed(app, 'delete', `/api/admin/users/${id}`).expect(200);
      expect((await http().get(`/api/public/shops/${shopSlug}`)).body.shop.userRatingCount).toBe(before - 1);
      await signed(app, 'delete', `/api/admin/users/${id}`).expect(404);
      const t3 = await login('09120000062');
      await http().delete('/api/account/me').set(auth(t3)).expect(200);
      await http().get('/api/account/me').set(auth(t3)).expect(401);
    });

    it('overview counts users and pending reviews', async () => {
      const o = (await signed(app, 'get', '/api/admin/overview').expect(200)).body;
      expect(o.users).toBeGreaterThan(5);
      expect(typeof o.pending_reviews).toBe('number');
    });
  });
});
