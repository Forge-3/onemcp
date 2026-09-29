/** Longest search text we ever store. Longer input is cut, never kept whole. */
export const SCRUBBED_QUERY_MAX = 160;

const DIGITS_IN_RUN = /\d/g;

/** Replace runs of digits/separators only when they hold ≥ 5 digits (phones, PESEL, NIP, card numbers…). */
function scrubNumbers(s: string): string {
  return s.replace(/\+?\d[\d\s().-]{3,}\d/g, (m) =>
    (m.match(DIGITS_IN_RUN)?.length ?? 0) >= 5 ? '<num>' : m,
  );
}

/**
 * Reduce an agent's search text to something safe to keep for demand analytics (OMCP-1302).
 *
 * Agents put whatever the user said into the query, so it may carry personal data or secrets. This removes
 * the identifiers that matter — e-mails, URLs, wallet addresses and hashes, IBANs, tokens/keys, UUIDs,
 * long numbers — and keeps the words that describe the *need* ("price of <addr> on polygon").
 * It runs in the gateway BEFORE the text is put on the event stream, so raw text never leaves the process.
 * Best effort by design: free text can still hold a name, hence the short limit, retention and access rules
 * documented in docs/analytics.md.
 */
export function scrubQuery(input: string): string {
  // Case-sensitive detectors first (base58 addresses mix upper and lower case).
  let s = input
    .normalize('NFKC')
    // eslint-disable-next-line no-control-regex -- strip control characters from untrusted text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<token>')
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g, (m) => (/\d/.test(m) ? '<addr>' : m));

  s = s
    .toLowerCase()
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/\b(?:https?|ftp|wss?):\/\/\S+/g, '<url>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<id>')
    .replace(/\b0x[0-9a-f]{8,}\b/g, '<addr>')
    .replace(/\b(?:bc1|tb1)[a-z0-9]{20,}\b/g, '<addr>')
    .replace(/\b[0-9a-f]{32,}\b/g, '<addr>')
    .replace(/\b[a-z]{2}\d{2}[a-z0-9]{11,30}\b/g, (m) => (/\d{6,}/.test(m) ? '<iban>' : m))
    // Long identifier-like strings that mix letters and digits: API keys, session ids, hashes.
    .replace(/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{24,}\b/g, '<token>');
  s = scrubNumbers(s).replace(/\s+/g, ' ').trim();

  if (s.length > SCRUBBED_QUERY_MAX) {
    s = s.slice(0, SCRUBBED_QUERY_MAX);
    // Do not leave half a placeholder at the cut.
    s = s.replace(/<[a-z]*$/, '').trim();
  }
  return s;
}
