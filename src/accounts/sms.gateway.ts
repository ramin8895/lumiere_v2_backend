import { BadGatewayException, Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { signRequest } from '../common/hmac';

/**
 * SMS goes out through nexcart-api (it owns the provider keys, daily cap and sender line):
 * POST {NEXCART_FEED_URL}/sms, signed like every other call. The body hash is part of the signed
 * path so a captured signature cannot be reused with another recipient or text.
 */
@Injectable()
export class SmsGateway {
  private readonly logger = new Logger(SmsGateway.name);
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  /** `code` set = one-time code (nexcart may use its service-line pattern); otherwise plain text. */
  async send(to: string, text: string, code?: string): Promise<void> {
    const body = JSON.stringify(code ? { to, text, code } : { to, text });
    const hash = createHash('sha256').update(body).digest('hex');
    const url = new URL(`${this.cfg.feedUrl}/sms`);
    const path = `${url.pathname}?h=${hash}`;
    const ts = String(Date.now());
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15_000);
    try {
      const res = await fetch(`${url.origin}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-lumiere-timestamp': ts,
          'x-lumiere-signature': signRequest(this.cfg.secret, ts, 'POST', path),
        },
        body,
        signal: ctl.signal,
      });
      if (!res.ok) {
        this.logger.warn(`sms relay -> ${res.status}`);
        throw new BadGatewayException('ارسال پیامک ممکن نشد.');
      }
    } catch (e) {
      if (e instanceof BadGatewayException) throw e;
      this.logger.warn(`sms relay failed: ${(e as Error).message}`);
      throw new BadGatewayException('ارسال پیامک ممکن نشد.');
    } finally {
      clearTimeout(timer);
    }
  }
}
