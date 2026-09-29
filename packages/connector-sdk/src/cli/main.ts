#!/usr/bin/env node
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { z } from 'zod';
import { createEmbedder, HashingEmbedder } from '../embeddings/embedder.js';
import { loadManifestDir, parseManifestYaml } from '../manifest/load.js';
import { ConnectorManifestSchema } from '../manifest/schema.js';
import { importOpenApi } from '../openapi/import.js';
import { importHar } from '../har/import.js';
import { SearchIndex, type SearchDoc } from '../search/index.js';
import { loadRootEnv } from './env.js';
import { renderReadme } from './readme.js';
import { runCalibration, runSearchEval } from './eval.js';
import { runSmoke } from './smoke.js';

loadRootEnv();
const program = new Command('onemcp-connector').description('onemcp connector tooling');

async function expandDirs(dirs: string[], all?: boolean): Promise<string[]> {
  if (!all) return dirs;
  const base = dirs[0] ?? 'connectors';
  const entries = await readdir(base, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => join(base, e.name))
    .sort();
}

async function embedderFromEnv(flag?: string) {
  return createEmbedder({
    provider: (flag ?? process.env.EMBEDDINGS_PROVIDER ?? 'auto') as 'auto' | 'onnx' | 'hash',
    model: process.env.EMBEDDINGS_MODEL ?? 'Xenova/bge-small-en-v1.5',
    cacheDir: process.env.EMBEDDINGS_CACHE_DIR ?? './models',
    log: (m) => console.error(`[embedder] ${m}`),
  });
}

program
  .command('validate')
  .argument('<dirs...>', 'connector directories (with manifest.yaml)')
  .option('--all', 'treat the first argument as a parent directory')
  .action(async (dirs: string[], o: { all?: boolean }) => {
    let failed = 0;
    for (const dir of await expandDirs(dirs, o.all)) {
      const r = await loadManifestDir(dir);
      if (r.ok) {
        console.log(
          `✔ ${dir}: ${r.manifest.capabilities.length} capabilities, hash ${r.manifestHash.slice(0, 12)}`,
        );
      } else {
        failed++;
        console.error(`✘ ${dir}`);
        for (const i of r.issues) console.error(`   ${i.path}: ${i.message}`);
      }
    }
    process.exitCode = failed ? 1 : 0;
  });

program
  .command('readme')
  .description('Generate README.md (capabilities + legal status) for connector directories')
  .argument('<dirs...>')
  .option('--all')
  .action(async (dirs: string[], o: { all?: boolean }) => {
    for (const dir of await expandDirs(dirs, o.all)) {
      const r = await loadManifestDir(dir);
      if (!r.ok) {
        console.error(`✘ ${dir}`);
        process.exitCode = 1;
        continue;
      }
      await writeFile(join(dir, 'README.md'), renderReadme(r.manifest));
      console.log(`✔ ${dir}/README.md`);
    }
  });

program
  .command('schema')
  .description('Export the manifest JSON Schema (for editors)')
  .option('--out <file>')
  .action(async (o: { out?: string }) => {
    const schema = z.toJSONSchema(ConnectorManifestSchema, { io: 'input', unrepresentable: 'any' });
    const json = `${JSON.stringify(schema, null, 2)}\n`;
    if (o.out) await writeFile(o.out, json);
    else process.stdout.write(json);
  });

program
  .command('import-openapi')
  .argument('<spec>', 'OpenAPI 3.x file (JSON or YAML)')
  .requiredOption('--provider <slug>')
  .option('--name <name>')
  .option('--base-url <url>')
  .option('--methods <list>', 'comma-separated HTTP methods', 'GET')
  .option('--include <regex>', 'only paths matching')
  .option('--out <dir>', 'write <dir>/manifest.yaml')
  .action(
    async (
      spec: string,
      o: {
        provider: string;
        name?: string;
        baseUrl?: string;
        methods: string;
        include?: string;
        out?: string;
      },
    ) => {
      const text = await readFile(spec, 'utf8');
      const doc = (spec.endsWith('.json') ? JSON.parse(text) : parseManifestYaml(text)) as Record<
        string,
        unknown
      >;
      const r = importOpenApi(doc, {
        provider: o.provider,
        ...(o.name ? { providerName: o.name } : {}),
        ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}),
        methods: o.methods.split(','),
        ...(o.include ? { include: new RegExp(o.include) } : {}),
      });
      for (const w of r.warnings) console.error(`! ${w}`);
      for (const i of r.issues) console.error(`✘ ${i.path}: ${i.message}`);
      if (o.out) {
        await mkdir(o.out, { recursive: true });
        await writeFile(join(o.out, 'manifest.yaml'), r.yaml);
        console.error(
          `Wrote ${join(o.out, 'manifest.yaml')} (${(r.manifest.capabilities as unknown[]).length} capabilities)`,
        );
      } else process.stdout.write(r.yaml);
      process.exitCode = r.issues.length ? 1 : 0;
    },
  );

program
  .command('import-har')
  .argument('<har>', 'HAR recording of an undocumented JSON API')
  .requiredOption('--provider <slug>')
  .option('--name <name>')
  .option('--host <host>', 'only requests to this host')
  .option('--out <dir>')
  .action(
    async (har: string, o: { provider: string; name?: string; host?: string; out?: string }) => {
      const r = importHar(JSON.parse(await readFile(har, 'utf8')), {
        provider: o.provider,
        ...(o.name ? { providerName: o.name } : {}),
        ...(o.host ? { host: o.host } : {}),
      });
      for (const w of r.warnings) console.error(`! ${w}`);
      for (const i of r.issues) console.error(`✘ ${i.path}: ${i.message}`);
      if (o.out) {
        await mkdir(o.out, { recursive: true });
        await writeFile(join(o.out, 'manifest.yaml'), r.yaml);
        console.error(`Wrote ${join(o.out, 'manifest.yaml')}`);
      } else process.stdout.write(r.yaml);
      process.exitCode = r.issues.length ? 1 : 0;
    },
  );

program
  .command('import-mcp')
  .argument('<url>', 'Streamable HTTP endpoint of an upstream MCP server')
  .requiredOption('--provider <slug>')
  .option('--name <name>')
  .option('--header <h...>', 'extra header "Name: value" (e.g. auth for import only; never stored)')
  .option('--allow-private <hostport>', 'dev only: allow a local server host:port')
  .option('--out <dir>')
  .action(
    async (
      url: string,
      o: {
        provider: string;
        name?: string;
        header?: string[];
        allowPrivate?: string;
        out?: string;
      },
    ) => {
      const { SafeHttpClient } = await import('../egress/safe-http.js');
      const { safeFetch } = await import('../egress/safe-fetch.js');
      const { connectMcp, listAllTools, manifestFromMcpTools } = await import('../mcp/upstream.js');
      const http = new SafeHttpClient({
        allowHttp: !!o.allowPrivate,
        allowPrivate: o.allowPrivate ? [o.allowPrivate] : [],
      });
      const headers = Object.fromEntries(
        (o.header ?? []).map((h) => [
          h.slice(0, h.indexOf(':')).trim(),
          h.slice(h.indexOf(':') + 1).trim(),
        ]),
      );
      const client = await connectMcp(url, {
        fetch: safeFetch(http, {
          allowHosts: [new URL(url).hostname],
          timeoutMs: 15000,
          maxBytes: 2_000_000,
        }),
        headers,
      });
      const tools = await listAllTools(client);
      await client.close();
      await http.close();
      const r = manifestFromMcpTools(tools, {
        url,
        provider: o.provider,
        ...(o.name ? { providerName: o.name } : {}),
      });
      for (const w of r.warnings) console.error(`! ${w}`);
      for (const i of r.issues) console.error(`✘ ${i.path}: ${i.message}`);
      if (o.out) {
        await mkdir(o.out, { recursive: true });
        await writeFile(join(o.out, 'manifest.yaml'), r.yaml);
        console.error(`Wrote ${join(o.out, 'manifest.yaml')} (${tools.length} tools, pinned)`);
      } else process.stdout.write(r.yaml);
      process.exitCode = r.issues.length ? 1 : 0;
    },
  );

program
  .command('publish')
  .argument('<dirs...>')
  .option('--all', 'treat the first argument as a parent directory')
  .option('--approve', 'publish immediately (dev/demo); otherwise the version waits in review')
  .option('--embedder <kind>', 'auto | onnx | hash')
  .action(async (dirs: string[], o: { all?: boolean; approve?: boolean; embedder?: string }) => {
    const { createDb } = await import('@onemcp/db');
    const { publishConnectorDir } = await import('../publish/index.js');
    const { Redis } = await import('ioredis');
    const db = createDb({ max: 2 });
    const redis = process.env.REDIS_URL
      ? new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 })
      : null;
    const embedder = await embedderFromEnv(o.embedder);
    let failed = 0;
    try {
      for (const dir of await expandDirs(dirs, o.all)) {
        const r = await publishConnectorDir(resolve(dir), {
          db,
          embedder,
          bus: redis ?? undefined,
          approve: !!o.approve,
          actor: process.env.USER ? `cli:${process.env.USER}` : 'cli',
        });
        if (r.ok) {
          console.log(
            `✔ ${dir}: v${r.version} ${r.status}${r.reused ? ' (unchanged)' : ''}, ${r.capabilities} capabilities [${embedder.model}]`,
          );
        } else {
          failed++;
          console.error(`✘ ${dir}`);
          for (const i of r.issues) console.error(`   ${i.path}: ${i.message}`);
        }
      }
    } finally {
      await db.$disconnect();
      redis?.disconnect();
    }
    process.exitCode = failed ? 1 : 0;
  });

program
  .command('eval')
  .option('--connectors <dir>', 'connectors directory', '../../connectors')
  .option('--file <file>', 'eval set', 'eval/search-eval.jsonl')
  .option('--embedder <kind>', 'auto | onnx | hash', 'hash')
  .option('--min-recall5 <n>', 'fail below this recall@5', '0')
  .option('--verbose')
  .action(
    async (o: {
      connectors: string;
      file: string;
      embedder: string;
      minRecall5: string;
      verbose?: boolean;
    }) => {
      const embedder = await embedderFromEnv(o.embedder);
      const r = await runSearchEval(o.connectors, o.file, embedder);
      console.log(
        `embedder=${embedder.model} cases=${r.cases} recall@1=${r.recallAt1.toFixed(3)} recall@5=${r.recallAt5.toFixed(3)} p95=${r.p95Ms.toFixed(2)}ms`,
      );
      if (o.verbose || r.misses.length)
        for (const m of r.misses)
          console.log(
            `  miss: "${m.query}" expected ${m.expected.join('|')} got ${m.got.join(', ')}`,
          );
      process.exitCode = r.recallAt5 < Number(o.minRecall5) ? 1 : 0;
    },
  );

program
  .command('calibrate')
  .description(
    'measure relevance signals of answered vs uncovered queries and suggest weak-match thresholds',
  )
  .option('--connectors <dir>', 'connectors directory', '../../connectors')
  .option('--file <file>', 'eval set (queries the catalog answers)', 'eval/search-eval.jsonl')
  .option('--gaps <file>', 'queries with no coverage', 'eval/search-gaps.jsonl')
  .option('--embedder <kind>', 'auto | onnx | hash', 'hash')
  .option('--max-fp <n>', 'max false-positive rate on answered queries', '0.05')
  .action(
    async (o: {
      connectors: string;
      file: string;
      gaps: string;
      embedder: string;
      maxFp: string;
    }) => {
      const embedder = await embedderFromEnv(o.embedder);
      const r = await runCalibration(o.connectors, o.file, o.gaps, embedder, Number(o.maxFp));
      console.log(JSON.stringify(r, null, 2));
    },
  );

program
  .command('smoke')
  .description('call every capability example against the live upstream (metadata-only report)')
  .argument('[dirs...]', 'connector directories (or the parent with --all)', ['connectors'])
  .option('--all', 'treat the argument as the parent directory of all connectors')
  .option('--only <prefixes>', 'comma-separated capability id prefixes, e.g. nbp.,gleif.')
  .option('--delay-ms <n>', 'pause between calls to the same provider', '300')
  .option('--report <file>', 'write a JSON report (metadata only)')
  .action(
    async (
      dirs: string[],
      o: { all?: boolean; only?: string; delayMs: string; report?: string },
    ) => {
      const list = await expandDirs(dirs, o.all);
      const results = await runSmoke(list, {
        ...(o.only ? { only: o.only.split(',').map((s) => s.trim()) } : {}),
        delayMs: Number(o.delayMs),
      });
      const icon = { ok: '✔', fail: '✖', skip: '·' } as const;
      for (const r of results) {
        const meta = r.httpStatus ? ` ${r.httpStatus} ${r.ms}ms ${r.bytes}B` : '';
        console.log(
          `${icon[r.status]} ${r.capability}${meta}${r.shape ? ` ${r.shape}` : ''}${r.reason ? ` — ${r.reason}` : ''}`,
        );
      }
      const count = (s: string) => results.filter((r) => r.status === s).length;
      console.log(`\nok=${count('ok')} fail=${count('fail')} skip=${count('skip')}`);
      if (o.report) {
        const report = { at: new Date().toISOString(), results };
        await writeFile(o.report, `${JSON.stringify(report, null, 2)}\n`);
        console.log(`report: ${o.report}`);
      }
      process.exitCode = count('fail') > 0 ? 1 : 0;
    },
  );

program
  .command('bench-embed')
  .option('--embedder <kind>', 'auto | onnx | hash', 'auto')
  .option('-n <n>', 'queries', '200')
  .action(async (o: { embedder: string; n: string }) => {
    const embedder = await embedderFromEnv(o.embedder);
    const n = Number(o.n);
    await embedder.embed(['warmup']);
    const times: number[] = [];
    for (let i = 0; i < n; i++) {
      const t0 = performance.now();
      await embedder.embed([`ethereum gas price now ${i}`]);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    console.log(
      `embedder=${embedder.model} n=${n} p50=${times[Math.floor(n / 2)]!.toFixed(3)}ms p95=${times[Math.floor(n * 0.95)]!.toFixed(3)}ms`,
    );
  });

program
  .command('bench-search')
  .option('--size <n>', 'synthetic capabilities', '10000')
  .action(async (o: { size: string }) => {
    const size = Number(o.size);
    const words = [
      'price',
      'block',
      'gas',
      'weather',
      'company',
      'rate',
      'token',
      'balance',
      'market',
      'history',
      'forecast',
      'registry',
      'wallet',
      'volume',
      'chart',
      'news',
      'stock',
      'bond',
      'invoice',
      'tax',
    ];
    const docs: SearchDoc[] = Array.from({ length: size }, (_, i) => {
      const w = (k: number) => words[(i * 7 + k * 13) % words.length]!;
      return {
        id: `p${i % 500}.g${i % 37}.a${i}`,
        providerSlug: `p${i % 500}`,
        providerName: `Provider ${i % 500}`,
        title: `${w(1)} ${w(2)} lookup ${i}`,
        summary: `Returns ${w(3)} and ${w(4)} data for ${w(5)} (synthetic ${i}).`,
        tags: [w(6), w(7)],
      };
    });
    const index = await new SearchIndex(new HashingEmbedder()).build(docs);
    const queries = [
      'ethereum gas price',
      'weather forecast warsaw',
      'company registry lookup',
      'cena bitcoina',
      'market volume history',
    ];
    const times: number[] = [];
    for (let i = 0; i < 300; i++) {
      const t0 = performance.now();
      await index.query(queries[i % queries.length]!, { limit: 5 });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    console.log(
      `search size=${size} p50=${times[150]!.toFixed(2)}ms p95=${times[285]!.toFixed(2)}ms`,
    );
  });

await program.parseAsync(process.argv);
