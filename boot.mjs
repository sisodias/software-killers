// Does it really start? Runs each recipe in recipes/ the way its page tells you to, on a clean GitHub machine: make the
// passwords, `docker compose up -d`, wait for the first page. Writes down how long that took and what it uses. No server of ours.
//   node boot.mjs plan SHARDS [ids]   the recipes, dealt over that many machines, as a GitHub matrix
//   node boot.mjs run OUT ids…        start these; one line each in OUT/id.tsv, first screen in OUT/id.png, a failure's own words in OUT/id.log
//   node boot.mjs merge DIR           adds the lines to boot.tsv; a failure never replaces an earlier success of the same recipe
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const HEAD = ['id', 'started', 'date', 'seconds', 'memory_mb', 'disk_mb', 'containers', 'version', 'title', 'recipe', 'note'];
export const rows = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').slice(1).filter(Boolean).map((l) => l.split('\t')) : []);
const flat = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const mark = (text) => createHash('sha1').update(text).digest('hex').slice(0, 10); // which wording of the recipe was started

// "PASSWORD_DB=hex:16 KEY=base64:32" -> values, the same shape `openssl rand` gives the reader.
export const secrets = (said) =>
  Object.fromEntries(said.split(' ').filter(Boolean).map((x) => { const [, name, how, n] = /^(\w+)=(\w+):(\d+)$/.exec(x); return [name, randomBytes(+n).toString(how)]; }));
const sh = (cmd, args, o = {}) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 60e3, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64e6, ...o });
const mb = (s) => {
  const m = /([\d.]+)\s*([KMG])i?B/i.exec(s);
  return m ? +m[1] * { K: 1 / 1024, M: 1, G: 1024 }[m[2].toUpperCase()] : 0;
};
async function answer(url) {
  try {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(8000) });
    const t = await r.text();
    return { code: r.status, door: /log.?in|sign.?in|authentication required/i.test(t), title: flat(/<title[^>]*>([^<]*)/i.exec(t)?.[1], 80) };
  } catch (e) {
    return { code: 0, why: e.cause?.code || e.name };
  }
}
// Jenkins answers 403 with a sign-in page: that is a start.
export const alive = (a) => (a.code >= 200 && a.code < 400) || a.code === 401 || (a.code === 403 && !!a.door);
// What a reader types when a recipe asks for something: the right shape, so that the app is tested and not the answer.
export const given = (k) =>
  /EMAIL|MAIL_FROM/.test(k) ? 'you@example.com' : /MAIL_DRIVER/.test(k) ? 'smtp' : /_IP$/.test(k) ? '127.0.0.1' : /(URL|ENDPOINT)$/.test(k) ? 'https://example.com' : 'to-be-filled-in';
// Some have nothing at "/": their sign-in page or their manual is where people start.
const DOORS = ['admin/', '_/', 'login', 'docs', 'ui/', 'health', 'rest/health'];
const trouble = (e) => {
  const l = String(e.stderr || e.message).split('\n').filter(Boolean);
  return flat(l.filter((x) => /error|invalid|denied|not found|no such|failed|unhealthy/i.test(x)).pop() || l.pop(), 140);
};
async function one([id, , port, , keys = '', asks = ''], out) {
  const date = new Date().toISOString().slice(0, 10);
  const text = readFileSync(`recipes/${id}.yaml`, 'utf8');
  const dir = `/tmp/boot/${id}`; // its own folder: some apps leave files here that only root may touch, and that must not stop the next one
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/compose.yaml`, text);
  const env = { ...secrets(keys), ...Object.fromEntries(asks.split(' ').filter(Boolean).map((k) => [k, given(k)])) };
  writeFileSync(`${dir}/.env`, Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(''));
  const dc = (args, t = 60e3) => sh('docker', ['compose', ...args], { cwd: dir, timeout: t });
  const said = (v) => writeFileSync(`${out}/${id}.tsv`, `${HEAD.map((h) => flat({ id, date, recipe: mark(text), ...v }[h], 160)).join('\t')}\n`);
  let step = 'reading the recipe';
  try {
    const plan = JSON.parse(dc(['config', '--format', 'json']));
    step = 'downloading';
    dc(['pull', '-q'], 420e3);
    step = 'starting';
    const t0 = Date.now();
    dc(['up', '-d', '--quiet-pull'], 300e3);
    step = 'waiting for its page';
    const root = `http://localhost:${port}/`;
    let url = root;
    let got = {};
    while (Date.now() - t0 < 300e3 && !alive((got = await answer(url)))) {
      if (got.code === 404 && Date.now() - t0 > 5e3)
        for (const door of DOORS) if (!alive(got) && alive((got = await answer(root + door)))) url = root + door;
      if (alive(got)) break;
      await sleep(1000);
    }
    const seconds = Math.round((Date.now() - t0) / 1000);
    if (alive(got)) {
      await sleep(20e3); // something that falls over after its first page has not started
      got = await answer(url);
      if (!alive(got)) return said({ started: 'no', note: 'answered once, then stopped' });
    } else return said({ started: 'no', note: `no page within 5 minutes (${got.code || got.why})` });
    const ids = dc(['ps', '-q']).trim().split('\n').filter(Boolean);
    const memory = sh('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', ...ids]).trim().split('\n').reduce((n, l) => n + mb(l.split('/')[0]), 0);
    const images = [...new Set(Object.values(plan.services).map((s) => s.image).filter(Boolean))];
    const disk = images.reduce((n, i) => n + +sh('docker', ['image', 'inspect', '-f', '{{.Size}}', i]) / 1e6, 0);
    const front = own(id, images, Object.values(plan.services).find((s) => s.ports?.some((p) => String(p.published) === port))?.image);
    const label = sh('docker', ['image', 'inspect', '-f', '{{index .Config.Labels "org.opencontainers.image.version"}}', front]).trim();
    const tag = front.split('@')[0].split('/').pop().split(':')[1] || '';
    said({ started: 'yes', seconds, memory_mb: Math.round(memory), disk_mb: Math.round(disk), containers: ids.length, version: /\d/.test(tag) ? tag : /\d/.test(label) ? label : '', title: got.title, note: url === root ? '' : `first page ${url.slice(root.length - 1)}` });
    try {
      sh('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--window-size=1280,800', '--timeout=15000', `--screenshot=${process.cwd()}/${out}/${id}.png`, url], { timeout: 45e3 });
    } catch { /* the numbers stand without a picture */ }
  } catch (e) {
    said({ started: 'no', note: `${step}: ${trouble(e)}` });
  } finally {
    if (/\tno\t/.test(readFileSync(`${out}/${id}.tsv`, 'utf8')))
      try { writeFileSync(`${out}/${id}.log`, `${dc(['ps', '-a'])}\n${dc(['logs', '--no-color', '--tail', '60'])}`); } catch { /* nothing ran */ }
    try { dc(['down', '-v', '--rmi', 'all', '--timeout', '3'], 120e3); } catch { /* the machine is thrown away */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* so is what root left behind */ }
  }
}
// Whose version it is: the image on the open port, unless that is a web server in front of the project's own.
export function own(id, images, front = images[0]) {
  const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const named = (i) => plain(i.split('@')[0].replace(/:[^/]*$/, '')).includes(plain(id));
  return named(front) ? front : images.find(named) || front;
}
// A machine having a bad day must not take back a start we saw; a changed recipe must earn it again.
export function merge(old, now) {
  const all = new Map(old.map((r) => [r[0], r]));
  for (const r of now) {
    const was = all.get(r[0]);
    if (r[1] === 'yes' || was?.[1] !== 'yes' || was[9] !== r[9]) all.set(r[0], r);
  }
  return [...all.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
const jobs = {
  plan(n, only = '') {
    const want = new Set(only.split(/[\s,]+/).filter(Boolean));
    const deal = Array.from({ length: +n || 12 }, () => []);
    rows('recipes.tsv').filter((r) => !want.size || want.has(r[0])).forEach(([id], i) => deal[i % deal.length].push(id));
    console.log(JSON.stringify(deal.filter((x) => x.length).map((x) => x.join(' '))));
  },
  async run(out, ...ids) {
    const at = new Map(rows('recipes.tsv').map((r) => [r[0], r]));
    mkdirSync(out, { recursive: true });
    for (const id of ids.flatMap((x) => x.split(' '))) {
      if (!at.has(id)) throw new Error(`recipes.tsv has no ${id}`);
      await one(at.get(id), out);
      console.log(readFileSync(`${out}/${id}.tsv`, 'utf8').trim());
    }
  },
  merge(dir) {
    const now = readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.tsv')).map((f) => readFileSync(`${dir}/${f}`, 'utf8').replace(/\n$/, '').split('\t'));
    const all = merge(rows('boot.tsv'), now);
    writeFileSync('boot.tsv', `${[HEAD, ...all].map((r) => r.join('\t')).join('\n')}\n`);
    console.log(`${now.length} tried, ${now.filter((r) => r[1] === 'yes').length} started; ${all.filter((r) => r[1] === 'yes').length} of ${all.length} on record`);
  },
};
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await jobs[process.argv[2]](...process.argv.slice(3));
