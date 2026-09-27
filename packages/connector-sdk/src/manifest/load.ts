import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalJson, sha256Hex } from '@onemcp/shared';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { parse as parseYaml } from 'yaml';
import type { ZodError } from 'zod';
import { ConnectorManifestSchema, type ConnectorManifest } from './schema.js';

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult =
  | { ok: true; manifest: ConnectorManifest; manifestHash: string }
  | { ok: false; issues: ValidationIssue[] };

function zodIssues(e: ZodError): ValidationIssue[] {
  return e.issues.map((i) => ({ path: i.path.join('.') || '(root)', message: i.message }));
}

/** SHA-256 of the canonical JSON of the *normalized* manifest (defaults applied). */
export function manifestHash(m: ConnectorManifest): string {
  return sha256Hex(canonicalJson(m));
}

/** Validate a parsed manifest object: zod schema + every input_schema must compile with ajv. */
export function validateManifest(raw: unknown): ValidationResult {
  const parsed = ConnectorManifestSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: zodIssues(parsed.error) };
  const ajv = new Ajv2020({ strict: false, allErrors: false });
  const issues: ValidationIssue[] = [];
  parsed.data.capabilities.forEach((c, i) => {
    try {
      ajv.compile(c.input_schema);
    } catch (e) {
      issues.push({ path: `capabilities.${i}.input_schema`, message: (e as Error).message });
    }
  });
  if (issues.length) return { ok: false, issues };
  return { ok: true, manifest: parsed.data, manifestHash: manifestHash(parsed.data) };
}

export function parseManifestYaml(text: string): unknown {
  // YAML 1.2 core schema: no custom tags, no code execution.
  return parseYaml(text, { schema: 'core', maxAliasCount: 50 });
}

export async function loadManifestDir(dir: string): Promise<ValidationResult> {
  let text: string;
  try {
    text = await readFile(join(dir, 'manifest.yaml'), 'utf8');
  } catch {
    return {
      ok: false,
      issues: [{ path: '(file)', message: `manifest.yaml not found in ${dir}` }],
    };
  }
  let raw: unknown;
  try {
    raw = parseManifestYaml(text);
  } catch (e) {
    return { ok: false, issues: [{ path: '(yaml)', message: (e as Error).message }] };
  }
  return validateManifest(raw);
}
