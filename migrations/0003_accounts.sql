-- user accounts: SMS-OTP login, 30-day sessions, favorites, reviews, shop ratings, price alerts

create table app_user (
  id            bigserial primary key,
  mobile        text not null unique,                 -- normalised 09xxxxxxxxx
  name          text,
  blocked       boolean not null default false,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz
);

-- one row per code sent; used both for verification and for rate limiting (no Redis needed)
create table otp_challenge (
  id          bigserial primary key,
  mobile      text not null,
  code_hash   text not null,
  ip_hash     text,
  attempts    integer not null default 0,
  expires_at  timestamptz not null,
  consumed_at timestamptz,
  created_at  timestamptz not null default now()
);
create index otp_challenge_mobile_idx on otp_challenge(mobile, created_at desc);
create index otp_challenge_ip_idx on otp_challenge(ip_hash, created_at desc);

-- opaque bearer tokens, stored hashed; revocable (logout, admin block)
create table user_session (
  id           bigserial primary key,
  user_id      bigint not null references app_user(id) on delete cascade,
  token_hash   text not null unique,
  user_agent   text,
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);
create index user_session_user_idx on user_session(user_id);
create index user_session_expiry_idx on user_session(expires_at);

create table favorite (
  user_id            bigint not null references app_user(id) on delete cascade,
  catalog_product_id bigint not null references catalog_product(id) on delete cascade,
  created_at         timestamptz not null default now(),
  primary key (user_id, catalog_product_id)
);
create index favorite_product_idx on favorite(catalog_product_id);

-- a text review waits for admin approval; a rating without text is published immediately
create table product_review (
  id                 bigserial primary key,
  catalog_product_id bigint not null references catalog_product(id) on delete cascade,
  user_id            bigint not null references app_user(id) on delete cascade,
  rating             smallint not null check (rating between 1 and 5),
  body               text,
  status             text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  moderated_at       timestamptz,
  unique (user_id, catalog_product_id)
);
create index product_review_queue_idx on product_review(status, created_at desc);
create index product_review_product_idx on product_review(catalog_product_id) where status = 'APPROVED';

create table shop_rating (
  user_id    bigint not null references app_user(id) on delete cascade,
  shop_id    bigint not null references shop(id) on delete cascade,
  rating     smallint not null check (rating between 1 and 5),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, shop_id)
);
create index shop_rating_shop_idx on shop_rating(shop_id);

-- aggregates are kept on the parent rows so listing/product pages never aggregate at read time
alter table catalog_product add column rating_avg numeric(3,2) not null default 0, add column rating_count integer not null default 0;
-- shop.rating_avg / rating_count come from the seller's own store via the feed and are overwritten on every sync,
-- so ratings given by marketplace users live in their own columns
alter table shop add column user_rating_avg numeric(3,2) not null default 0, add column user_rating_count integer not null default 0;

-- target_price null = "tell me when it gets cheaper than base_price"; otherwise "when it reaches target_price"
create table price_alert (
  id                 bigserial primary key,
  user_id            bigint not null references app_user(id) on delete cascade,
  catalog_product_id bigint not null references catalog_product(id) on delete cascade,
  target_price       bigint,
  base_price         bigint not null,
  active             boolean not null default true,
  last_notified_at   timestamptz,
  created_at         timestamptz not null default now(),
  unique (user_id, catalog_product_id)
);
create index price_alert_active_idx on price_alert(catalog_product_id) where active;
