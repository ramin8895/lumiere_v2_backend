import { Module } from '@nestjs/common';
import { AccountController } from './accounts/account.controller';
import { AccountService } from './accounts/account.service';
import { AccountsRepository } from './accounts/accounts.repository';
import { AdminAccountsController } from './accounts/admin-accounts.controller';
import { AlertsService } from './accounts/alerts.service';
import { AuthService } from './accounts/auth.service';
import { SmsGateway } from './accounts/sms.gateway';
import { UserGuard } from './accounts/user.guard';
import { AdminController } from './admin/admin.controller';
import { CategoriesRepository } from './catalog/categories.repository';
import { CategoriesService } from './catalog/categories.service';
import { ListingsRepository } from './catalog/listings.repository';
import { MappingRepository } from './catalog/mapping.repository';
import { PriceHistoryRepository } from './catalog/price-history.repository';
import { HmacGuard } from './common/hmac.guard';
import { DbModule } from './db/db.module';
import { EligibilityRepository } from './eligibility/eligibility.repository';
import { FeedClient } from './feed/feed.client';
import { GoController } from './go/go.controller';
import { GoService } from './go/go.service';
import { HealthController } from './health.controller';
import { PublicController } from './public/public.controller';
import { PublicRepository } from './public/public.repository';
import { PublicService } from './public/public.service';
import { ShopsRepository } from './shops/shops.repository';
import { SyncCompatController } from './sync/sync-compat.controller';
import { SyncService } from './sync/sync.service';

@Module({
  imports: [DbModule],
  controllers: [HealthController, PublicController, GoController, AdminController, SyncCompatController, AccountController, AdminAccountsController],
  providers: [
    HmacGuard, FeedClient, SyncService, ShopsRepository, ListingsRepository, CategoriesRepository, MappingRepository,
    CategoriesService, PriceHistoryRepository, EligibilityRepository, PublicRepository, PublicService, GoService,
    AccountsRepository, AuthService, AccountService, AlertsService, SmsGateway, UserGuard,
  ],
})
export class AppModule {}
