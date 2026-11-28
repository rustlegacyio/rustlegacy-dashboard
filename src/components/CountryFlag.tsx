/**
 * Flag of a two-letter country code, as an image from flagcdn.com: Windows draws no flag emoji (it shows the letters).
 * Decorative: the country name or code is always written next to it. Nothing for an unknown or malformed code.
 */
export function CountryFlag({ code }: { code: string | null }) {
  if (!code || !/^[A-Za-z]{2}$/.test(code)) return null;
  // eslint-disable-next-line @next/next/no-img-element -- a 20 px remote SVG, next/image would only add a proxy hop
  return <img src={`https://flagcdn.com/${code.toLowerCase()}.svg`} alt="" width={20} height={15} loading="lazy" className="inline-block h-[15px] w-5 flex-none border border-line object-cover" />;
}
