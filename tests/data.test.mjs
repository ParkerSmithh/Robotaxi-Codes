// Program settings, link rules and directory validation (scripts/lib/program.mjs),
// plus the real data files.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readProgram, submissionGates, publicProgram, normalizeLink, maskLink, buildDirectory, rankFor, DEFAULT_SETTINGS } from '../scripts/lib/program.mjs';
import { makeCheck } from './helpers/check.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const t = makeCheck();
const { check } = t;
const RULE = 'ride.example-robotaxi.test/r';
const open = readProgram({ ...DEFAULT_SETTINGS, submissions_enabled: true, terms_verified: true, allowed_link_rules: [RULE] }).settings;
const NOW = Date.parse('2026-12-22T12:00:00Z');
const entry = (o = {}) => ({ link: `https://${RULE}/JANE123`, name: 'Jane R.', contributor: 'jane', listed: '2026-12-01', confirmed: '2026-12-20', ...o });

console.log('\n# The real data files');
{
  const p = readProgram(JSON.parse(readFileSync(join(ROOT, 'data', 'program.json'), 'utf8')));
  check('program.json is valid', p.errors.length === 0, p.errors);
  check('program: $10 / 15 / $150, live', p.settings.reward_amount === 10 && p.settings.monthly_limit === 15 && p.settings.monthly_max === 150 && p.settings.status === 'live');
  check('program: no new-rider reward invented', p.settings.new_rider_reward === '');
  check('program: posting closed until the format and terms are confirmed', submissionGates(p.settings).includes('link_format_not_confirmed') && submissionGates(p.settings).includes('terms_not_verified'));
  check('program: Tesla vehicle referral formats blocked', ['tesla.com/referral', 'tesla.com/*/referral', 'ts.la'].every(r => p.settings.blocked_link_rules.includes(r)));
  const d = buildDirectory(p.settings, JSON.parse(readFileSync(join(ROOT, 'data', 'referrals.json'), 'utf8')));
  check('referrals.json is valid', d.errors.length === 0, d.errors);
}

console.log('\n# Program settings');
{
  check('unknown setting is an error', readProgram({ statuss: 'live' }).errors.length === 1);
  check('bad status is an error', readProgram({ status: 'soon' }).errors.length === 1);
  check('bad rule is an error', readProgram({ allowed_link_rules: ['not a rule'] }).errors.length === 1);
  check('bad terms url is an error', readProgram({ terms_url: 'http://x.com' }).errors.length === 1);
  check('rules are normalized', readProgram({ allowed_link_rules: ['https://www.Example.com/R/'] }).settings.allowed_link_rules[0] === 'example.com/r');
  check('all gates pass when open', submissionGates(open).length === 0 && publicProgram(open).submissions_open === true);
  check('paused program closes posting', submissionGates({ ...open, status: 'paused' }).includes('program_not_live'));
  check('public program hides nothing it shouldn\'t show and omits an empty new-rider reward', publicProgram(open).new_rider_reward === null && Array.isArray(publicProgram(open).closed_because));
}

console.log('\n# Link validation');
{
  const n = l => normalizeLink(l, open);
  check('valid link accepted', n(`https://${RULE}/ABC`).value === `https://${RULE}/ABC`);
  check('subdomain covered', !n(`https://www.${RULE}/ABC`).error);
  check('tracking tags dropped, other parameters kept in order', n(`https://${RULE}/ABC?utm_source=x&ref=1&fbclid=y&b=2`).value === `https://${RULE}/ABC?ref=1&b=2`);
  check('http refused', n(`http://${RULE}/ABC`).error === 'invalid_link');
  check('credentials refused', n(`https://u:p@${RULE}/ABC`).error === 'invalid_link');
  check('odd port refused', n('https://ride.example-robotaxi.test:8443/r/ABC').error === 'invalid_link');
  check('IP host refused', n('https://1.2.3.4/r/x').error === 'invalid_link');
  check('punycode refused', n('https://xn--tsla-9qa.com/r/x').error === 'invalid_link');
  check('quotes and spaces refused', n(`https://${RULE}/A"B`).error === 'invalid_link' && n(`https://${RULE}/A B`).error === 'invalid_link');
  check('javascript: refused', n('javascript:alert(1)').error === 'invalid_link');
  check('tesla.com/referral refused as vehicle link', n('https://www.tesla.com/referral/jane123').error === 'vehicle_referral_link');
  check('tesla.com/en_CA/referral refused', n('https://tesla.com/en_CA/referral?code=x').error === 'vehicle_referral_link');
  check('ts.la refused', n('https://ts.la/jane123').error === 'vehicle_referral_link');
  check('vehicle links refused even with no allow rules', normalizeLink('https://ts.la/x', readProgram({}).settings).error === 'vehicle_referral_link');
  check('other hosts refused', n('https://evil.example.com/r/x').error === 'link_not_official');
  check('wrong path refused', n(`https://ride.example-robotaxi.test/x/ABC`).error === 'link_not_official');
  check('no rules: nothing accepted', normalizeLink(`https://${RULE}/ABC`, readProgram({}).settings).error === 'link_format_not_confirmed');
  check('duplicate detection norm ignores param order and case', n(`https://${RULE}/ABC?b=2&a=1`).norm === n(`https://${RULE}/abc?a=1&b=2`).norm);
  check('mask hides the code', maskLink(`https://${RULE}/JANE1234`) === 'ride.example-robotaxi.test/r/JA•••34');
}

console.log('\n# Directory validation');
{
  const b = (list, s = open) => buildDirectory(s, { referrals: list }, NOW);
  const ok = b([entry()]);
  check('valid entry published', ok.errors.length === 0 && ok.listings.length === 1 && ok.contributors === 1);
  const L = ok.listings[0];
  check('published fields only', Object.keys(L).sort().join() === 'anonymous,confirmed_on,id,link,listed_on,name,preview,rank_key');
  check('id is stable 12-hex', /^[0-9a-f]{12}$/.test(L.id) && b([entry()]).listings[0].id === L.id);
  check('rank key comes from the contributor', L.rank_key === rankFor('jane'));
  check('contributor username not published', !JSON.stringify(ok.listings).includes('"jane"'));
  check('anonymous shows Anonymous', b([entry({ anonymous: true, name: undefined })]).listings[0].name === 'Anonymous');
  check('paused counted as contributor but not listed', (r => r.listings.length === 0 && r.contributors === 1 && !r.errors.length)(b([entry({ status: 'paused' })])));
  check('ended program hides every listing', b([entry()], { ...open, status: 'ended' }).listings.length === 0);
  const err = (o, re, label) => { const r = b([entry(o)]); check(label, r.errors.some(e => re.test(e)), r.errors); };
  err({ link: 'https://ts.la/jane' }, /vehicle referral/, 'vehicle link fails the build');
  err({ link: 'https://other.example.com/r/x' }, /allowed_link_rules/, 'unofficial link fails the build');
  err({ link: `https://${RULE}/JANE123?utm_source=x` }, /cleaned link/, 'uncleaned link asks for the cleaned form');
  err({ contributor: 'Bad Name!' }, /GitHub username/, 'bad contributor fails');
  err({ name: 'J' }, /name must be/, 'short name fails');
  err({ name: 'see https://x.com' }, /links or email/, 'link in name fails');
  err({ listed: '2027-01-01' }, /future/, 'future date fails');
  err({ confirmed: '2026-11-01' }, /before listed/, 'confirmed before listed fails');
  err({ status: 'deleted' }, /status must be/, 'bad status fails');
  err({ extra: 1 }, /unknown field/, 'unknown field fails');
  err({ anonymous: 'yes' }, /true or false/, 'bad anonymous fails');
  const dupL = b([entry(), entry({ contributor: 'bob', link: `https://${RULE}/jane123` })]);
  check('duplicate link (case-insensitive) fails', dupL.errors.some(e => /duplicate link/.test(e)), dupL.errors);
  const dupC = b([entry(), entry({ link: `https://${RULE}/OTHER` })]);
  check('second listing for one contributor fails', dupC.errors.some(e => /one listing per contributor/.test(e)), dupC.errors);
  check('referrals.json without a list fails', buildDirectory(open, [], NOW).errors.length === 1);
  const closed = buildDirectory(readProgram({}).settings, { referrals: [entry()] }, NOW);
  check('with no allow rules, any listing fails the build', closed.errors.some(e => /no allowed_link_rules/.test(e)));
}

console.log('\n# Fair rotation keys');
{
  const keys = Array.from({ length: 200 }, (_, i) => rankFor('user' + i));
  check('rank keys are 31-bit', keys.every(k => Number.isInteger(k) && k >= 0 && k < 2 ** 31));
  check('rank keys spread out', new Set(keys).size === 200 && keys.filter(k => k < 2 ** 30).length > 60 && keys.filter(k => k < 2 ** 30).length < 140);
}

t.finish();
