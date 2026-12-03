import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { AccountsRepository } from './accounts.repository';
import { SmsGateway } from './sms.gateway';

const MAX_PER_RUN = 300;

/** Runs after every sync (prices have just been refreshed): sends price-drop SMS and re-arms alerts. */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig, private readonly repo: AccountsRepository, private readonly sms: SmsGateway) {}

  async process(): Promise<{ sent: number; failed: number }> {
    await this.repo.rebaseAlerts();
    const due = await this.repo.dueAlerts(MAX_PER_RUN);
    let sent = 0;
    let failed = 0;
    for (const a of due) {
      const title = a.title.length > 60 ? `${a.title.slice(0, 57)}…` : a.title;
      const price = new Intl.NumberFormat('fa-IR').format(a.price_min);
      const text = `${this.cfg.siteName}\nقیمت «${title}» به ${price} تومان رسید.\n${this.cfg.siteUrl}/p/${a.product_id}`;
      try {
        await this.sms.send(a.mobile, text);
        await this.repo.markNotified(a.id, a.price_min, a.target_price !== null);
        sent++;
      } catch {
        // leave the alert armed: the next sync retries
        failed++;
      }
    }
    if (due.length) this.logger.log(`price alerts: ${sent} sent, ${failed} failed`);
    return { sent, failed };
  }
}
