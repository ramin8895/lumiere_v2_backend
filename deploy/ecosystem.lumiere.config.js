// PM2 apps for Lumiere. Kept in its own file so /home/nexcart/ecosystem.config.js is not touched.
// Start (as the nexcart user):  pm2 start /home/nexcart/ecosystem.lumiere.config.js && pm2 save
//
// lumiere-api does not read .env by itself, so Node loads it (Node >= 20.6).
// lumiere-web: `next start` loads .env.local from its cwd at runtime.
const BASE = '/var/www/lumiere';

module.exports = {
  apps: [
    {
      name: 'lumiere-api',
      cwd: `${BASE}/lumiere_v2_backend`,
      script: 'dist/main.js',
      node_args: '--env-file=.env',
      env: { NODE_ENV: 'production' },
      instances: 1,
      autorestart: true,
      max_memory_restart: '300M',
    },
    {
      name: 'lumiere-web',
      cwd: `${BASE}/lumiere_v2_front`,
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3003 -H 127.0.0.1',
      env: { NODE_ENV: 'production' },
      instances: 1,
      autorestart: true,
      max_memory_restart: '400M',
    },
  ],
};
