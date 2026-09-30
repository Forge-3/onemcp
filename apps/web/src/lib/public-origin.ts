/**
 * Normalised public origin of the web app for index.html meta tags, or null when unusable. Only plain
 * http(s) origins pass: the value is spliced into HTML, so anything else is refused, never escaped.
 * Mirrors the check in infra/nginx/40-onemcp-config.sh.
 */
export function publicOrigin(raw: string): string | null {
  const v = raw.trim().replace(/\/+$/, '');
  return /^https?:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/.test(v) ? v : null;
}
