/**
 * Text normalization for search: lowercase, strip diacritics, tokenize, stopwords, light stemming and a
 * small bilingual (PL → EN) lexicon so Polish queries hit an English catalog without an LLM.
 */
const STOP = new Set(
  (
    'a an the of for in on at to and or is are be by with from as it its this that what which how me my i ' +
    'get give show find tell current now please do does can you we our your about into per vs via ' +
    'i w we z ze na do od po o u dla jest sa jak jaki jaka jakie ile czy mi mnie pokaz podaj daj sprawdz ' +
    'moj moja moje to ten ta te tego tej oraz albo lub a sie przez jego jej ich co kto gdzie kiedy'
  ).split(/\s+/),
);

/** Stem (prefix, diacritics removed) → English expansions. Prefix match requires ≥ 4 chars of stem. */
const LEXICON: Array<[string, string[]]> = [
  ['cen', ['price']],
  ['kosztuj', ['price']],
  ['kurs', ['exchange', 'rate', 'price']],
  ['walut', ['currency', 'exchange', 'fx']],
  ['wymian', ['exchange', 'convert']],
  ['przelicz', ['convert', 'exchange']],
  ['pogod', ['weather', 'forecast']],
  ['temperatur', ['temperature', 'weather']],
  ['prognoz', ['forecast']],
  ['deszcz', ['precipitation', 'weather']],
  ['wiatr', ['wind', 'weather']],
  ['blok', ['block']],
  ['ostatni', ['latest']],
  ['najnowsz', ['latest']],
  ['aktualn', ['current', 'latest']],
  ['bieza', ['current']],
  ['teraz', ['current']],
  ['dzis', ['today', 'current']],
  ['wczoraj', ['yesterday', 'historical']],
  ['gaz', ['gas', 'fee']],
  ['oplat', ['fee', 'gas']],
  ['prowizj', ['fee']],
  ['transakc', ['transaction', 'transactions']],
  ['przelew', ['transfer', 'transaction']],
  ['portfel', ['wallet', 'address', 'account']],
  ['adres', ['address']],
  ['sald', ['balance']],
  ['stan', ['balance']],
  ['kont', ['account']],
  ['kryptowalut', ['crypto', 'coin', 'cryptocurrency']],
  ['krypto', ['crypto', 'coin']],
  ['monet', ['coin', 'crypto']],
  ['eter', ['ethereum', 'eth']],
  ['ethereum', ['ethereum', 'eth']],
  ['bitcoin', ['bitcoin', 'btc']],
  ['zlota', ['gold']],
  ['zloto', ['gold']],
  ['zlocie', ['gold']],
  ['zlot', ['pln']],
  ['euro', ['eur']],
  ['dolar', ['usd', 'dollar']],
  ['frank', ['chf']],
  ['funt', ['gbp']],
  ['firm', ['company', 'entity', 'legal']],
  ['spolk', ['company', 'entity']],
  ['przedsiebiorst', ['company']],
  ['podmiot', ['entity', 'legal']],
  ['rejestr', ['registry', 'register']],
  ['wypis', ['extract', 'registry']],
  ['odpis', ['extract', 'registry']],
  ['zarzad', ['board', 'management']],
  ['wlasciciel', ['owner', 'ownership', 'parent']],
  ['szuk', ['search', 'find']],
  ['wyszuk', ['search', 'find']],
  ['znajdz', ['search', 'find']],
  ['rynk', ['market']],
  ['rynek', ['market']],
  ['kapitalizac', ['market', 'cap', 'capitalization']],
  ['wolumen', ['volume']],
  ['histor', ['history', 'historical', 'chart']],
  ['wykres', ['chart', 'history']],
  ['trend', ['trending']],
  ['popularn', ['trending', 'top']],
  ['ranking', ['top', 'markets', 'rank']],
  ['miast', ['city', 'location', 'geocoding']],
  ['miejscowosc', ['city', 'location', 'geocoding']],
  ['lokalizac', ['location', 'geocoding']],
  ['wspolrzedn', ['coordinates', 'geocoding', 'latitude']],
  ['artykul', ['article', 'wikipedia', 'summary']],
  ['encyklopedi', ['wikipedia', 'encyclopedia']],
  ['streszcz', ['summary']],
  ['podsumow', ['summary']],
  ['protokol', ['protocol', 'defi']],
  ['zablokowan', ['tvl', 'locked']],
  ['plynnosc', ['liquidity', 'tvl']],
  ['stablecoin', ['stablecoin']],
  ['lista', ['list']],
  ['wszystk', ['all', 'list']],
  ['tabel', ['table']],
  ['srednia', ['average', 'mid']],
  ['gielda', ['exchange', 'market']],
  ['token', ['token']],
  ['numer', ['number']],
  ['wysokosc', ['height', 'number']],
  ['sieci', ['network', 'chain']],
  ['lancuch', ['chain']],
  ['samochod', ['vehicle', 'car']],
  ['pojazd', ['vehicle', 'car']],
  ['marka', ['make', 'brand']],
  ['marki', ['make', 'brand']],
  ['rocznik', ['year', 'model']],
  ['serwisow', ['recall', 'campaign']],
  ['wycofan', ['recall']],
  ['usterk', ['defect', 'failure']],
  ['wadliw', ['defect']],
  ['awari', ['failure', 'defect']],
  ['skarg', ['complaints']],
  ['reklamac', ['complaints', 'warranty']],
  ['bezpieczenstw', ['safety']],
  ['silnik', ['engine']],
  ['paliw', ['fuel']],
  ['elektryk', ['electric', 'ev']],
  ['bateri', ['battery']],
  ['akumulator', ['battery']],
  ['rachun', ['bank', 'account']],
  ['bial', ['whitelist']],
  ['podat', ['tax', 'vat']],
  ['faktur', ['invoice']],
  ['kontrahent', ['supplier', 'company']],
  ['dostawc', ['supplier']],
  ['ue', ['eu']],
];

/** English synonyms (applied after lexicon). */
const SYNONYMS: Record<string, string[]> = {
  quote: ['price'],
  cost: ['price'],
  value: ['price'],
  worth: ['price'],
  fx: ['exchange', 'currency'],
  forex: ['exchange', 'currency'],
  rates: ['rate'],
  eth: ['ethereum'],
  ether: ['ethereum'],
  btc: ['bitcoin'],
  gwei: ['gas'],
  fees: ['fee', 'gas'],
  recent: ['latest'],
  newest: ['latest'],
  firm: ['company'],
  business: ['company'],
  corporation: ['company'],
  lei: ['lei', 'entity'],
  temperature: ['weather'],
  rain: ['precipitation', 'weather'],
  coins: ['coin'],
  tokens: ['token'],
  transactions: ['transaction'],
  txs: ['transaction'],
  tx: ['transaction'],
  height: ['block', 'number'],
  historical: ['history'],
  chart: ['history'],
  wiki: ['wikipedia'],
  encyclopedia: ['wikipedia'],
  capitalization: ['cap', 'market'],
  mcap: ['market', 'cap'],
  tvl: ['tvl', 'locked'],
  recalls: ['recall'],
  complaint: ['complaints'],
  automobile: ['vehicle', 'car'],
  cars: ['car', 'vehicle'],
  vehicles: ['vehicle'],
  brand: ['make'],
  defects: ['defect'],
  iban: ['bank', 'account'],
};

export function stripDiacritics(s: string): string {
  return s
    .replace(/[łŁ]/g, (c) => (c === 'ł' ? 'l' : 'L'))
    .normalize('NFD')
    .replace(/\p{M}+/gu, '');
}

function stemEn(t: string): string {
  if (t.length > 5 && t.endsWith('ies')) return `${t.slice(0, -3)}y`;
  if (t.length > 4 && t.endsWith('ing')) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith('es') && /(ch|sh|x|ss)es$/.test(t)) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us'))
    return t.slice(0, -1);
  return t;
}

export function rawTokens(text: string): string[] {
  return stripDiacritics(text.toLowerCase())
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0 && t.length < 40);
}

function lexiconExpand(t: string): string[] {
  const out: string[] = [];
  for (const [stem, exp] of LEXICON) {
    if (t === stem || (stem.length >= 3 && t.startsWith(stem) && t.length - stem.length <= 6))
      out.push(...exp);
  }
  return out;
}

/**
 * Tokens for indexing/querying. `expand` adds lexicon + synonym expansions (used for queries and docs).
 */
export function analyze(text: string, opts: { expand?: boolean } = {}): string[] {
  const out: string[] = [];
  for (const raw of rawTokens(text)) {
    if (STOP.has(raw)) continue;
    const base = stemEn(raw);
    out.push(base);
    if (opts.expand) {
      for (const e of lexiconExpand(raw)) out.push(e);
      for (const e of SYNONYMS[base] ?? SYNONYMS[raw] ?? []) out.push(e);
    }
  }
  return out;
}
