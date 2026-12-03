import { BadRequestException, ForbiddenException, HttpException, Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { AccountsRepository, UserRow } from './accounts.repository';
import { normalizeMobile } from './phone';
import { SmsGateway } from './sms.gateway';

const RESEND_SECONDS = 60;
const MAX_PER_MOBILE_HOUR = 5;
const MAX_PER_IP_HOUR = 20;
const MAX_ATTEMPTS = 5;

const tooMany = (message: string, retryAfter?: number) =>
  new HttpException({ statusCode: 429, message, retryAfter }, 429);

export const publicUser = (u: UserRow) => ({ id: u.id, mobile: u.mobile, name: u.name });

@Injectable()
export class AuthService {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly repo: AccountsRepository,
    private readonly sms: SmsGateway,
  ) {}

  private hashCode(mobile: string, code: string) {
    return createHash('sha256').update(`${this.cfg.hashSalt}|${mobile}|${code}`).digest('hex');
  }
  private hashIp(ip: string) {
    return createHash('sha256').update(`${this.cfg.hashSalt}|ip|${ip}`).digest('hex').slice(0, 32);
  }
  static hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  async requestCode(rawMobile: string, ip: string) {
    const mobile = normalizeMobile(rawMobile);
    if (!mobile) throw new BadRequestException('شماره موبایل معتبر نیست.');

    const existing = await this.repo.userByMobile(mobile);
    if (existing?.blocked) throw new ForbiddenException('این شماره مسدود شده است.');

    const last = await this.repo.lastChallenge(mobile);
    if (last) {
      const wait = RESEND_SECONDS - Math.floor((Date.now() - new Date(last.created_at).getTime()) / 1000);
      if (wait > 0) throw tooMany(`برای دریافت کد دوباره ${wait} ثانیه صبر کنید.`, wait);
    }
    const ipHash = this.hashIp(ip || 'unknown');
    if ((await this.repo.countChallenges('mobile', mobile, 60)) >= MAX_PER_MOBILE_HOUR
      || (await this.repo.countChallenges('ip_hash', ipHash, 60)) >= MAX_PER_IP_HOUR) {
      throw tooMany('تعداد درخواست‌ها زیاد است. بعداً دوباره تلاش کنید.', 3600);
    }

    const code = String(randomInt(100000, 1000000));
    const row = await this.repo.createChallenge(mobile, this.hashCode(mobile, code), ipHash, this.cfg.otpTtlSeconds);
    try {
      await this.sms.send(mobile, `${this.cfg.siteName}\nکد ورود شما: ${code}`, code);
    } catch (e) {
      // a code the user never received must not count against their limits
      await this.repo.deleteChallenge(row!.id);
      throw e;
    }
    return { ok: true, expiresIn: this.cfg.otpTtlSeconds, retryAfter: RESEND_SECONDS };
  }

  async verifyCode(rawMobile: string, code: string, name: string | undefined, userAgent: string | null) {
    const mobile = normalizeMobile(rawMobile);
    if (!mobile) throw new BadRequestException('شماره موبایل معتبر نیست.');
    const digits = code.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/\D/g, '');

    const ch = await this.repo.takeAttempt(mobile, MAX_ATTEMPTS);
    if (!ch) throw new BadRequestException('کد منقضی شده یا تعداد تلاش‌ها تمام شده است. کد جدید بگیرید.');

    const a = Buffer.from(this.hashCode(mobile, digits), 'utf8');
    const b = Buffer.from(ch.code_hash, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new BadRequestException(`کد اشتباه است. ${MAX_ATTEMPTS - ch.attempts} تلاش باقی مانده است.`);
    }
    if (!(await this.repo.consumeChallenge(ch.id))) throw new BadRequestException('این کد قبلاً استفاده شده است.');

    const user = await this.repo.upsertUserLogin(mobile, name?.trim() || null);
    if (!user || user.blocked) throw new ForbiddenException('این حساب مسدود شده است.');

    const token = randomBytes(32).toString('base64url');
    const session = await this.repo.createSession(user.id, AuthService.hashToken(token), userAgent?.slice(0, 200) ?? null, this.cfg.sessionDays);
    void this.repo.purgeStale().catch(() => undefined);
    return { token, expiresAt: session!.expires_at, user: publicUser(user) };
  }

  logout(token: string) {
    return this.repo.deleteSession(AuthService.hashToken(token));
  }
}
