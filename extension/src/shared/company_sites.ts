/**
 * Main sites of one company, so a move between them is not undone (D-2026-12-23-B).
 * Exact addresses, with or without "www.": a subdomain is on the list only when named.
 * Nothing goes on where a stranger can put up a page or form of their own: sites.google.com,
 * forms.office.com, icloud.com, Outlook on the web (Bookings, shared calendars), a video or
 * social site. A product or room listing inside the company's own page does not count.
 * Checked 2026-12-23: each group shares TLS certificates or names one owner in them,
 * or, for Google and Amazon, is the company's own name in another country. yandex.kz,
 * .com.tr and .uz are off: their certificates name another owner.
 */
const countries = (name: string, endings: string): string[] => endings.split(" ").map((ending) => `${name}.${ending}`);

export const COMPANY_SITES: readonly (readonly string[])[] = [
  ["bbc.com", "bbc.co.uk"],
  countries("amazon", "com co.uk de fr it es nl se pl ie com.be ca com.mx com.br co.jp in com.au sg ae sa com.tr eg co.za"),
  ["accounts.google.com", ...countries("google", "com co.uk de fr es it nl pl ca com.au co.in co.jp com.br ch at be com.tr ie pt se com.mx co.kr co.nz co.za com.sg com.ar")],
  ["microsoft.com", "account.microsoft.com", "live.com", "login.live.com", "account.live.com",
    "outlook.com", "hotmail.com", "office.com", "microsoft365.com", "login.microsoftonline.com", "m365.cloud.microsoft",
    "bing.com", "msn.com", "xbox.com"],
  ["apple.com", "account.apple.com", "appleid.apple.com"],
  ["yandex.ru", "yandex.com", "yandex.by", "ya.ru", "passport.yandex.ru", "sso.passport.yandex.ru", "sso.ya.ru"],
  // Routers get names under myfritz.net, so only these two exact addresses are the company's.
  ["myfritz.net", "sso.myfritz.net"],
  countries("adidas", "com co.uk de fr es it nl ca pl ie at ch be se"),
  countries("zalando", "com co.uk de fr es it nl pl at ch be se dk fi no cz ie"),
  countries("airbnb", "com co.uk de fr es it ca com.au co.in nl ie pt pl se at ch be com.br mx"),
];

/**
 * Whether a page of a company sends the person to one of its listed main sites. The page may
 * be on any address under a listed one, also where a stranger can publish (outlook.live.com):
 * only the place the person lands on has to be the company's own.
 */
export function isSameCompany(from: string, to: string): boolean {
  const [a, b] = [from, to].map((host) => host.toLowerCase().replace(/^www\./, "")) as [string, string];
  return COMPANY_SITES.some((sites) => sites.includes(b) && sites.some((site) => `.${a}`.endsWith(`.${site}`)));
}
