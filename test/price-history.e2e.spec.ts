import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Server } from 'http';
import { DbService } from '../src/db/db.service';
import { SyncService } from '../src/sync/sync.service';
import { createApp, resetDb, signed } from './helpers';
import { merchant, MockState, product, startMockFeed } from './mock-feed';

describe('price history, similar products, compare, deals (real Postgres)', () => {
  let app: INestApplication;
  let feed: Server;
  let db: DbService;
  const state: MockState = { merchants: [], products: {}, productRequests: [], failProducts: false };
  const http = () => request(app.getHttpServer());
  let ids: number[] = [];

  beforeAll(async () => {
    await resetDb();
    const f = await startMockFeed(state);
    feed = f.server;
    app = await createApp(f.url);
    db = app.get(DbService);
    state.merchants = [merchant({ tenantId: 't1', name: 'یک', subdomain: 'one', storeUrl: 'https://one.nexcart.ir' })];
    state.products.t1 = [0, 1, 2, 3].map((i) =>
      product({ id: `p${i}`, slug: `p${i}`, title: `کاور گوشی مدل ${i}`, brandName: i < 3 ? 'Acme' : 'Other', price: 100_000 * (i + 1), categoryPath: 'کاور',
        attributes: [{ name: 'جنس', value: 'سیلیکون' }, { name: i % 2 ? 'رنگ' : 'وزن', value: String(i) }] }));
    await app.get(SyncService).syncAll();
    const cat = (await signed(app, 'post', '/api/admin/categories').send({ name: 'کاور', slug: 'cover' }).expect(201)).body;
    const src = (await signed(app, 'get', '/api/admin/source-categories?mapped=false').expect(200)).body;
    await signed(app, 'post', '/api/admin/mappings').send({ sourceCategoryIds: src.map((s: any) => s.id), categoryId: cat.id }).expect(201);
    ids = (await http().get('/api/public/products').query({ sort: 'price_asc' }).expect(200)).body.items.map((i: any) => i.id);
  });

  afterAll(async () => {
    await app.close();
    feed.close();
  });

  it('a sync pass records one row per product per day, and re-running the same day overwrites', async () => {
    await app.get(SyncService).syncAll();
    await app.get(SyncService).syncAll();
    const rows = await db.query('select * from price_history order by catalog_product_id');
    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((r: any) => r.catalog_product_id)).size).toBe(4);
  });

  it('price-history returns the series with stats; unknown product is 404', async () => {
    const id = ids[1];
    const today = (await db.one<{ price_min: number }>('select price_min from price_history where catalog_product_id = $1', [id]))!.price_min;
    await db.query(`insert into price_history(catalog_product_id, day, price_min, price_max, offer_count) values
      ($1, current_date - 20, $2, $2, 1), ($1, current_date - 10, $3, $3, 1)`, [id, today * 2, today * 1.5]);
    const body = (await http().get(`/api/public/products/${id}/price-history`).query({ days: 30 }).expect(200)).body;
    expect(body.points).toHaveLength(3);
    expect(body.points[0].price_min).toBe(today * 2);
    expect(body.stats).toMatchObject({ lowest: today, highest: today * 2, current: today, changePct: -50 });
    await http().get('/api/public/products/999999/price-history').expect(404);
    await http().get(`/api/public/products/${id}/price-history`).query({ days: 3 }).expect(400);
  });

  it('deals lists products that dropped below their 30 day average', async () => {
    const id = ids[1];
    const deals = (await http().get('/api/public/deals').expect(200)).body;
    expect(deals.map((d: any) => d.id)).toEqual([id]);
    expect(deals[0].drop_pct).toBeGreaterThanOrEqual(5);
    expect(deals[0].prev_price).toBeGreaterThan(deals[0].price_min);
  });

  it('product page carries similar products: same category, same brand first, never itself', async () => {
    const p = (await http().get(`/api/public/products/${ids[0]}`).expect(200)).body;
    expect(p.similar.map((s: any) => s.id)).not.toContain(ids[0]);
    expect(p.similar).toHaveLength(3);
    const brandOf = async (id: number) => (await http().get(`/api/public/products/${id}`).expect(200)).body.brand;
    expect(await brandOf(p.similar[0].id)).toBe('Acme');
  });

  it('compare merges spec names into rows, keeps order, caps at 4, rejects junk', async () => {
    const body = (await http().get('/api/public/compare').query({ ids: `${ids[1]},${ids[0]},${ids[1]},abc` }).expect(200)).body;
    expect(body.products.map((p: any) => p.id)).toEqual([ids[1], ids[0]]);
    const row = (n: string) => body.specs.find((s: any) => s.name === n);
    expect(row('جنس').values).toEqual(['سیلیکون', 'سیلیکون']);
    expect(row('رنگ').values.filter((v: any) => v === null)).toHaveLength(1); // only one of the two has it
    await http().get('/api/public/compare').query({ ids: 'x' }).expect(400);
    expect((await http().get('/api/public/compare').query({ ids: ids.join(',') + ',99999' }).expect(200)).body.products.length).toBeLessThanOrEqual(4);
  });

  it('stats and popular answer even when empty', async () => {
    expect((await http().get('/api/public/stats').expect(200)).body).toMatchObject({ products: 4, shops: 1 });
    expect((await http().get('/api/public/popular').expect(200)).body).toEqual([]);
  });
});
