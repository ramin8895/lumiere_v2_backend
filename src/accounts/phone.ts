const DIGITS: Record<string, string> = {};
'۰۱۲۳۴۵۶۷۸۹'.split('').forEach((d, i) => (DIGITS[d] = String(i)));
'٠١٢٣٤٥٦٧٨٩'.split('').forEach((d, i) => (DIGITS[d] = String(i)));

/** Accepts 0912…, 912…, +98912…, 0098912…, Persian/Arabic digits. Returns 09xxxxxxxxx or null. */
export function normalizeMobile(input: string | null | undefined): string | null {
  if (!input) return null;
  let d = input.replace(/[۰-۹٠-٩]/g, (c) => DIGITS[c]).replace(/\D/g, '');
  if (d.startsWith('0098')) d = d.slice(4);
  else if (d.startsWith('98')) d = d.slice(2);
  if (d.startsWith('9') && d.length === 10) d = `0${d}`;
  return /^09\d{9}$/.test(d) ? d : null;
}
