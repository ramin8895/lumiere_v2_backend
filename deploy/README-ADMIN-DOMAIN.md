# Move Lumiere to lumiere.ir + admin.lumiere.ir

The public site and admin UI are served by the **same** Next.js process on port 3003. The hostname distinction is handled by the frontend middleware; Nginx must preserve the original host with `proxy_set_header Host $host` (the shared `nexcart-proxy.conf` snippet already does this).

## 1. DNS and certificate

Create DNS records for both `lumiere.ir` and `admin.lumiere.ir` pointing to the same server. If the domain has AAAA records, ensure IPv6 reaches this server too.

Issue one certificate containing both names:

```bash
certbot certonly --webroot -w /var/www/certbot -d lumiere.ir -d admin.lumiere.ir
```

## 2. Frontend runtime environment

Update `/var/www/lumiere/lumiere_v2_front/.env.local`:

```dotenv
SITE_URL=https://lumiere.ir
PUBLIC_HOST=lumiere.ir
ADMIN_HOST=admin.lumiere.ir
```

Keep `LUMIERE_API_URL=http://127.0.0.1:4100/api`. Do not put `LUMIERE_SYNC_SECRET` in the frontend environment.

Update the backend `.env` `SITE_URL` to `https://lumiere.ir` if it is used for generated public links.

## 3. Nginx

Review `lumiere-ir.conf` in this directory. It serves both hostnames to the same Next.js process and uses the certificate created above.

Install it as a new site first, test, then reload:

```bash
install -m 644 deploy/lumiere-ir.conf /etc/nginx/sites-available/lumiere-ir.conf
ln -s /etc/nginx/sites-available/lumiere-ir.conf /etc/nginx/sites-enabled/lumiere-ir.conf
nginx -t && systemctl reload nginx
```

Do not remove the old `lumiere.nexcart.ir` site until DNS, TLS, redirects, public routes, and admin-host routing have been verified.

## 4. Restart and verify

```bash
cd /var/www/lumiere/lumiere_v2_front
npm run build
pm2 reload lumiere-web --update-env
```

Check:
- `https://lumiere.ir/` shows the public storefront.
- `https://admin.lumiere.ir/` shows the admin shell without the public header/footer.
- `https://lumiere.ir/admin-internal` does not expose the admin shell.
- Admin responses carry `X-Robots-Tag: noindex, nofollow, noarchive`.

## Important security boundary

The current admin page is a placeholder. Do not treat hostname separation as authentication. Before adding admin actions, implement administrator login, server-side session verification, role/permission checks, and a server-side HMAC proxy. Never send the HMAC secret to browser JavaScript. Keep the NestJS `/api/admin/*` endpoints inaccessible directly from the public internet.
