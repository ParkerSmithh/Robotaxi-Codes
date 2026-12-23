// Pre-deploy isolation check: `npm run check:config`.
// Fails unless wrangler.jsonc uses exactly Robotaxi Codes' own resources, the
// bindings match what worker/ reads, and nothing that gets deployed (worker/,
// migrations/, wrangler.jsonc, and the GitHub Pages sources site/ and public/)
// refers to Cybercab Hunter.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const EXPECT = {
  name: 'robotaxi-codes',
  d1: { binding: 'robotaxi_codes_db', database_name: 'robotaxi-codes-db', database_id: '0018c924-cf24-4866-80d7-4d7e083aa494' },
  kv: { binding: 'robotaxi_codes_sessions', id: '12c361a1773845fdb8ac5d71045cc61b' },
  crons: ['0 * * * *'],
  secrets: ['GOOGLE_CLIENT_SECRET', 'ADMIN_EMAILS', 'TURNSTILE_SECRET_KEY'],
  vars: ['ENVIRONMENT', 'FRONTEND_URL', 'API_URL', 'ALLOWED_ORIGINS', 'TURNSTILE_SITE_KEY', 'GOOGLE_CLIENT_ID'],
  values: {
    ENVIRONMENT: 'production',
    FRONTEND_URL: 'https://parkersmithh.github.io/RobotaxiCodes/',
    API_URL: 'https://robotaxi-codes.contactjoeclos.workers.dev',
    ALLOWED_ORIGINS: 'https://parkersmithh.github.io',
    TURNSTILE_SITE_KEY: '0x4AAAAAAG-tvshHEE3CHstO',
    GOOGLE_CLIENT_ID: '661535997167-sjnkse72lj4hunf3vrl9triulnulrfd9.apps.googleusercontent.com'
  }
};
// Names, hosts and bindings from Cybercab Hunter's own configuration and code.
const FORBIDDEN = [/cybercabhunter/i, /cybercab-hunter/i, /cybercab_hunter/i, /TESLA_SESSIONS/, /REVIEWS_LIMITER/, /GOOGLE_REDIRECT_URI/];

let fails = 0;
const check = (label, ok, extra) => { console.log(`  ${ok ? 'ok' : 'FAIL'} - ${label}${!ok && extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''}`); if (!ok) fails++; };

// JSONC: drop comments outside strings, then trailing commas.
const stripJsonc = s => s.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str || '').replace(/,(\s*[}\]])/g, '$1');
const cfg = JSON.parse(stripJsonc(readFileSync('wrangler.jsonc', 'utf8')));

console.log('\n# wrangler.jsonc');
check(`Worker name is ${EXPECT.name}`, cfg.name === EXPECT.name, cfg.name);
check('no environments inherited from elsewhere', !cfg.env, Object.keys(cfg.env || {}));
check('exactly one D1 database, ours', cfg.d1_databases?.length === 1 && Object.entries(EXPECT.d1).every(([k, v]) => cfg.d1_databases[0][k] === v), cfg.d1_databases);
check('exactly one KV namespace, ours', cfg.kv_namespaces?.length === 1 && Object.entries(EXPECT.kv).every(([k, v]) => cfg.kv_namespaces[0][k] === v), cfg.kv_namespaces);
check('KV has no preview_id from another project', !cfg.kv_namespaces?.[0]?.preview_id);
check('hourly cron only', JSON.stringify(cfg.triggers?.crons) === JSON.stringify(EXPECT.crons), cfg.triggers);
const other = ['r2_buckets', 'durable_objects', 'queues', 'services', 'ai', 'vectorize', 'analytics_engine_datasets', 'hyperdrive', 'unsafe', 'ratelimits', 'workflows', 'tail_consumers', 'dispatch_namespaces', 'mtls_certificates', 'browser', 'send_email'];
check('no other bindings (R2, DO, queues, services, AI, rate limiters…)', other.every(k => !cfg[k]), other.filter(k => cfg[k]));
check('no route or custom domain other than our own', !(cfg.routes || []).some(r => FORBIDDEN.some(f => f.test(JSON.stringify(r)))), cfg.routes);
check('only the expected vars', Object.keys(cfg.vars || {}).sort().join() === [...EXPECT.vars].sort().join(), Object.keys(cfg.vars || {}));
check('no secret values in vars', !Object.keys(cfg.vars || {}).some(k => EXPECT.secrets.includes(k)));
check('static assets: the Worker copy of the site, binding ASSETS', cfg.assets?.directory === './dist-worker' && cfg.assets?.binding === 'ASSETS', cfg.assets);
check('only API, OAuth and /go run the Worker first', JSON.stringify(cfg.assets?.run_worker_first) === JSON.stringify(['/api/*', '/oauth/*', '/go/*']), cfg.assets?.run_worker_first);
check('deploy builds the Worker copy of the site', cfg.build?.command === 'node scripts/build.mjs --target worker', cfg.build);
for (const [k, v] of Object.entries(EXPECT.values)) check(`${k} = ${v}`, cfg.vars?.[k] === v, cfg.vars?.[k]);
check('request (invocation) logs are off, so OAuth query strings and headers are never logged', cfg.observability?.enabled === true && cfg.observability?.logs?.invocation_logs === false, cfg.observability);
check('CORS allowlist has no wildcard', !String(cfg.vars?.ALLOWED_ORIGINS).includes('*'));
check('served on workers.dev only, no routes', cfg.workers_dev === true && !cfg.routes && cfg.preview_urls === false);

// Every env.X the Worker reads must be a binding, var, secret or ASSETS.
console.log('\n# Bindings used by worker/');
const files = dir => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : [p]; });
const used = new Set();
for (const f of files('worker')) for (const m of readFileSync(f, 'utf8').matchAll(/\benv\.([A-Za-z_][A-Za-z0-9_]*)/g)) used.add(m[1]);
const known = new Set([EXPECT.d1.binding, EXPECT.kv.binding, 'ASSETS', ...EXPECT.vars, ...EXPECT.secrets]);
check('worker reads only configured bindings', [...used].every(u => known.has(u)), [...used].filter(u => !known.has(u)));
check(`worker uses ${EXPECT.d1.binding} and ${EXPECT.kv.binding}`, used.has(EXPECT.d1.binding) && used.has(EXPECT.kv.binding));
const index = readFileSync('worker/index.js', 'utf8');
check('worker has a scheduled() handler for the cron', /async scheduled\(/.test(index));

console.log('\n# No Cybercab Hunter references in deployed files');
const deployed = ['wrangler.jsonc', 'site.config.json', ...files('worker'), ...files('migrations'), ...files('public'), ...files('site')];
const scan = deployed.filter(f => ['.html', '.js', '.mjs', '.css', '.json', '.jsonc', '.sql', '.txt', '.xml', '.webmanifest', ''].includes(extname(f)));
const hits = [];
for (const f of scan) {
  const text = readFileSync(f, 'utf8');
  for (const re of FORBIDDEN) if (re.test(text)) hits.push(`${f}: ${re}`);
}
check(`${scan.length} files scanned, no Cybercab Hunter names, hosts or bindings`, hits.length === 0, hits);

console.log(fails ? `\n${fails} check(s) FAILED` : '\nIsolation checks passed.');
process.exit(fails ? 1 : 0);
