-- one row per catalog product per day: the lowest / highest offer price at the last sync of that day
create table price_history (
  catalog_product_id bigint not null references catalog_product(id) on delete cascade,
  day         date    not null,
  price_min   bigint  not null,
  price_max   bigint  not null,
  offer_count integer not null,
  in_stock    boolean not null default true,
  primary key (catalog_product_id, day)
);
create index price_history_day_idx on price_history(day);
