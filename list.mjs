// Everything this repository does by itself. No packages.
//   node list.mjs check [BASE]     every line has the right shape; lines new since BASE name products the site knows
//   node list.mjs apply EVENT      turns a "Fix an answer" or "Add software" issue into a line (EVENT is GitHub's event file)
//   node list.mjs readme           writes the "You can switch today" tables into README.md
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { HEAD, NEW, clean, odd, parse, wrong } from './line.mjs';

export const SITE = 'https://software.sisolabs.space';
const files = () => readdirSync('answers').filter((f) => f.endsWith('.tsv')).sort();
const open = (f) => parse(readFileSync(`answers/${f}`, 'utf8'));
const save = (f, rows) => writeFileSync(`answers/${f}`, [HEAD, ...rows.sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((r) => r.join('\t'))].join('\n') + '\n');
const added = () => (existsSync('missing.tsv') ? parse(readFileSync('missing.tsv', 'utf8')) : []);
const ask = async (id) => {
  const r = await fetch(`${SITE}/api/software/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(15000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${SITE} answered ${r.status}. Try again later.`);
  return r.json();
};
// A paid product and an open project the site knows, or the reason they are not.
async function known([id, , , best]) {
  const p = await ask(id);
  if (!p) return `${id} is not on ${SITE}`;
  if (p.kind === 'open') return `${id} is open source itself`;
  if (best === '-') return '';
  const o = await ask(best);
  if (!o) return `${best} is not on ${SITE}. Search there for its name; the id is the last part of its address`;
  return ['open', 'source'].includes(o.kind) ? '' : `${best} is not open source`;
}

// The answers that are new or different since that commit.
export const since = (base, cwd = '.') =>
  execFileSync('git', ['diff', '--unified=0', base, '--', 'answers'], { cwd, encoding: 'utf8', maxBuffer: 5e7 })
    .split('\n')
    .filter((l) => /^\+(?!\+\+ )/.test(l) && l.slice(1) !== HEAD)
    .map((l) => l.slice(1).split('\t'));

async function check(base) {
  const bad = [];
  const seen = new Map();
  for (const f of files()) {
    if (readFileSync(`answers/${f}`, 'utf8').split('\n')[0] !== HEAD) bad.push(`${f}: the first line changed`);
    for (const r of open(f)) {
      const w = wrong(r) || (seen.has(r[0]) ? `is already in ${seen.get(r[0])}` : '');
      seen.set(r[0], f);
      if (w) bad.push(`${f}: ${r[0]} ${w}`);
    }
  }
  const twice = new Set();
  for (const r of added()) {
    const w = odd(r) || (twice.has(r[1].toLowerCase()) ? 'is there twice' : '');
    twice.add(r[1]?.toLowerCase());
    if (w) bad.push(`missing.tsv: ${r[0]} ${w}`);
  }
  if (base && !bad.length) {
    const changed = since(base);
    if (changed.length > 200) console.log(`${changed.length} lines changed; only the first 200 were looked up`);
    for (const r of changed.slice(0, 200)) {
      const w = await known(r);
      if (w) bad.push(w);
    }
  }
  if (bad.length) throw new Error(bad.slice(0, 40).join('\n'));
  console.log(`${seen.size} answers, all in order`);
}

// GitHub writes a form as "### Label", a blank line, then what the person typed.
export const form = (body) => Object.fromEntries([...`${body || ''}`.replace(/\r/g, '').matchAll(/^### (.+)\n+([\s\S]*?)(?=\n### |$(?![\s\S]))/gm)].map(([, k, v]) => [k.trim(), v.trim()]));
const idOf = (s) => clean(s).replace(/^https?:\/\/[^/]+\/s\//, '').replace(/[/?#].*$/, '').toLowerCase().replace(/\s+/g, '-');
export function rowOf(body) {
  const f = form(body);
  const answer = { Yes: 'yes', Partly: 'part', No: 'no' }[(f['Can people leave it for something open?'] || '').split(',')[0].trim()] || '';
  return [idOf(f['Paid product']), '', answer, answer === 'no' ? '-' : idOf(f['What replaces it']), clean(f['What would they lose?']), clean(f['What carries over?'])];
}
export function newOf(body) {
  const f = form(body);
  const kind = { 'Open source': 'open', 'Paid or closed': 'paid' }[f['What is it?']] || '';
  const address = clean(f['Its own web address'], 300).replace(/^(?!https?:)/i, 'https://');
  return [clean(f.Name, 80), address, kind, clean(f['What does it do?']), kind === 'paid' ? '' : clean(f['Which paid products can it stand in for?'])];
}
async function add(body) {
  const row = newOf(body);
  const why = odd(row);
  if (why) throw new Error(`${row[0] || 'This'} ${why}`);
  // The site sends an address it knows to that product's page.
  const r = await fetch(`${SITE}/go/${row[1]}`, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
  const at = r.headers.get('location') || '';
  if (/\/s\//.test(at)) throw new Error(`${row[1]} is on the site already: ${new URL(at, SITE).href}`);
  const rest = added().filter((x) => x[1].toLowerCase() !== row[1].toLowerCase());
  writeFileSync('missing.tsv', [NEW, ...[...rest, row].map((x) => x.join('\t'))].join('\n') + '\n');
  console.log(`missing.tsv: ${row[0]}`);
}
export async function apply(event) {
  const { issue } = JSON.parse(readFileSync(event, 'utf8'));
  if (form(issue.body)['Its own web address'] !== undefined) return add(issue.body);
  const row = rowOf(issue.body);
  const why = wrong(row) || (await known(row));
  if (why) throw new Error(why);
  const p = await ask(row[0]);
  row[1] = clean(p.name, 80);
  const f = files().find((x) => open(x).some((r) => r[0] === row[0])) || `${p.jobs?.[0] || 'other'}.tsv`;
  save(f, [...(existsSync(`answers/${f}`) ? open(f).filter((r) => r[0] !== row[0]) : []), row]);
  console.log(`${f}: ${row[0]}`);
}

function readme() {
  const jobs = new Map(parse(readFileSync('jobs.tsv', 'utf8')).map(([id, n]) => [id, n]));
  const named = new Map(parse(readFileSync('projects.tsv', 'utf8')).map(([id, n]) => [id, n]));
  const esc = (s) => s.replace(/[|[\]]/g, ' ');
  let n = 0;
  let all = 0;
  const parts = files().map((f) => {
    const rows = open(f);
    all += rows.length;
    const yes = rows.filter((r) => r[2] === 'yes');
    n += yes.length;
    const id = f.replace('.tsv', '');
    const name = jobs.get(id) || id;
    return yes.length ? [name, `### [${esc(name)}](${SITE}/jobs/${id})\n\n${yes.map((r) => `- [${esc(r[1])}](${SITE}/s/${r[0]}) → [${esc(named.get(r[3]) || r[3])}](${SITE}/s/${r[3]})${r[4] ? `. You lose: ${esc(r[4])}` : ''}`).join('\n')}`] : null;
  });
  const body = parts.filter(Boolean).sort((a, b) => a[0].localeCompare(b[0], 'en')).map(([, t]) => t).join('\n\n');
  const [top] = readFileSync('README.md', 'utf8').split('<!-- list -->');
  writeFileSync('README.md', `${top}<!-- list -->\n\n${n.toLocaleString('en')} of the ${all.toLocaleString('en')} paid products compared so far can go today. The site is stricter: when few people use or look after the replacement, it says "Partly" or shows none. The rest, with what they would cost you, are in [answers](answers).\n\n${body}\n`);
  console.log(n, 'of', all);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [, , what, arg] = process.argv;
  try {
    await { check, apply, readme }[what](arg);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
