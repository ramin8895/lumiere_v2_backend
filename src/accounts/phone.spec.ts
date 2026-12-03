import { normalizeMobile } from './phone';

describe('normalizeMobile', () => {
  it.each([
    ['09121234567', '09121234567'],
    ['9121234567', '09121234567'],
    ['+989121234567', '09121234567'],
    ['00989121234567', '09121234567'],
    ['۰۹۱۲۱۲۳۴۵۶۷', '09121234567'],
    ['0912 123 4567', '09121234567'],
  ])('%s -> %s', (input, out) => expect(normalizeMobile(input)).toBe(out));

  it.each(['', '0912', '02112345678', '091212345678', 'abc', null])('rejects %p', (v) => expect(normalizeMobile(v as any)).toBeNull());
});
