import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';

const KEEP_DAYS = 400;

@Injectable()
export class PriceHistoryRepository {
  constructor(private readonly db: DbService) {}

  /**
   * Record today's price for every visible product (idempotent: later passes of the same day overwrite the row).
   * Rows without a price (price on request) are skipped. Old rows are pruned.
   */
  async snapshot(): Promise<number> {
    const rows = await this.db.query(
      `insert into price_history(catalog_product_id, day, price_min, price_max, offer_count, in_stock)
       select id, current_date, price_min, coalesce(price_max, price_min), offer_count, in_stock
       from catalog_product where status = 'ACTIVE' and offer_count > 0 and price_min is not null and price_min > 0
       on conflict (catalog_product_id, day) do update
         set price_min = excluded.price_min, price_max = excluded.price_max, offer_count = excluded.offer_count, in_stock = excluded.in_stock
       returning 1`);
    await this.db.query(`delete from price_history where day < current_date - $1::int`, [KEEP_DAYS]);
    return rows.length;
  }

  series(productId: number, days: number) {
    return this.db.query<{ day: string; price_min: number; price_max: number; offer_count: number }>(
      `select to_char(day, 'YYYY-MM-DD') as day, price_min, price_max, offer_count
       from price_history where catalog_product_id = $1 and day >= current_date - $2::int order by day`, [productId, days]);
  }

  /** products whose lowest price is at least `minDropPct` below their average of the previous 30 days */
  deals(limit: number, minDropPct = 5) {
    return this.db.query(
      `select cp.id, cp.slug, cp.title, cp.brand, cp.images->>0 as image, cp.offer_count, cp.price_min, cp.price_max, cp.in_stock,
              round(h.avg_price)::bigint as prev_price,
              round((h.avg_price - cp.price_min) * 100.0 / h.avg_price)::int as drop_pct
       from catalog_product cp
       join lateral (
         select avg(price_min) as avg_price, count(*) as n from price_history x
         where x.catalog_product_id = cp.id and x.day < current_date and x.day >= current_date - 30
       ) h on h.n >= 2
       where cp.status = 'ACTIVE' and cp.offer_count > 0 and cp.in_stock and cp.price_min is not null
         and cp.price_min <= h.avg_price * (1 - $2::numeric / 100)
       order by drop_pct desc, cp.offer_count desc limit $1`, [limit, minDropPct]);
  }
}
