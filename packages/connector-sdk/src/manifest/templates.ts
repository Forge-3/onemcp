/**
 * `{{args.name}}` substitution — no expressions, no logic (docs/connector-manifest.md).
 */
export const TEMPLATE_RE = /\{\{\s*args\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const ANY_BRACES = /\{\{|\}\}/;
const EXACT_RE = /^\{\{\s*args\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/;

/** Names of args referenced by a template string. Throws on anything that is not `{{args.x}}`. */
export function templateRefs(value: string): string[] {
  const refs: string[] = [];
  const stripped = value.replace(TEMPLATE_RE, (_m, name: string) => {
    refs.push(name);
    return '';
  });
  if (ANY_BRACES.test(stripped)) {
    throw new Error(`Invalid template "${value}": only {{args.<name>}} is allowed`);
  }
  return refs;
}

/** If the whole string is a single template, return the arg name (raw value substitution). */
export function exactTemplate(value: string): string | null {
  const m = EXACT_RE.exec(value);
  return m ? m[1]! : null;
}

/** Collect template refs from any JSON-ish value (for body templates). */
export function collectRefs(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(...templateRefs(value));
  else if (Array.isArray(value)) value.forEach((v) => collectRefs(v, out));
  else if (value && typeof value === 'object')
    Object.values(value).forEach((v) => collectRefs(v, out));
  return out;
}
