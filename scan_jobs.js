const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// ─── CONFIGURE THESE ──────────────────────────────────────────────────────────

const OUTPUT_PATH = path.join(__dirname, `fresh_roles_${new Date().toISOString().slice(0,10)}.json`);

// Path to a persistent Chrome profile (keeps you logged into LinkedIn etc.)
// Create one by running: npx playwright open --browser chromium --user-data-dir ./my-profile https://linkedin.com
const PROFILE_PATH = path.join(__dirname, 'my-profile');

// Companies you've already applied to — skip them in results
const APPLIED_COMPANIES = new Set([
  // 'stripe', 'monzo', 'deliveroo',  // add as you go
]);

// Recruiters/agencies to skip
const SKIP_AGENCIES = [
  'hays', 'goodman masson', 'harmonic', 'robert half', 'michael page',
  'marks sattin', 'investigo', 'walker hamill', 'edenbrook', 'we do group',
  'reed', 'morgan mckinley', 'talentful', 'antal',
];

// Job title keywords that MUST appear for a role to be considered
// Edit these to match your target roles
const KEEP_KEYWORDS = [
  'strategic finance', 'fp&a', 'finance business partner',
  'head of finance', 'vp finance', 'vp of finance',
  'finance & strategy', 'finance and strategy',
];

// Job title keywords that disqualify a role
const SKIP_TITLE_KEYWORDS = [
  'accountant', 'controller', 'management account', 'cfo',
  'fixed term', 'maternity', 'interim', 'payroll', 'tax', 'treasury',
  'audit', 'compliance',
];

// ─── SCORING ──────────────────────────────────────────────────────────────────

function isGoodRole(title, company) {
  const t = (title || '').toLowerCase();
  const c = (company || '').toLowerCase();
  if (!t) return false;
  if (APPLIED_COMPANIES.has(c)) return false;
  if (SKIP_AGENCIES.some(a => c.includes(a))) return false;
  if (SKIP_TITLE_KEYWORDS.some(k => t.includes(k))) return false;
  // Skip plain "Finance Manager" unless it's FP&A/strategic/planning flavour
  if (t.match(/^finance manager$/) || (t.includes('finance manager') && !t.includes('fp&a') && !t.includes('strategic') && !t.includes('planning'))) return false;
  return KEEP_KEYWORDS.some(k => t.includes(k));
}

function fitScore(title) {
  const t = (title || '').toLowerCase();
  let score = 60;
  if (t.includes('strategic finance')) score += 20;
  if (t.includes('fp&a')) score += 15;
  if (t.includes('finance business partner')) score += 15;
  if (t.includes('head of finance')) score += 10;
  if (t.includes('vp finance') || t.includes('vp of finance')) score += 10;
  if (t.includes('finance & strategy') || t.includes('finance and strategy')) score += 18;
  if (t.includes('manager') || t.includes('lead') || t.includes('director')) score += 5;
  if (t.includes('senior')) score += 5;
  return Math.min(score, 95);
}

// ─── SCRAPERS ─────────────────────────────────────────────────────────────────

async function scrapeLinkedIn(page, roles) {
  // Edit these search queries to match your target roles
  const searches = [
    { q: '"strategic finance"',       encoded: '%22strategic+finance%22' },
    { q: '"FP&A manager"',            encoded: '%22FP%26A+manager%22' },
    { q: '"FP&A lead"',               encoded: '%22FP%26A+lead%22' },
    { q: '"finance business partner"',encoded: '%22finance+business+partner%22' },
    { q: '"head of finance"',         encoded: '%22head+of+finance%22' },
    { q: '"VP finance"',              encoded: '%22VP+finance%22' },
    { q: '"finance & strategy"',      encoded: '%22finance+%26+strategy%22' },
  ];
  const seen = new Set();
  for (const s of searches) {
    try {
      // f_TPR=r86400 = posted in last 24h. Change to r604800 for last 7 days.
      const url = `https://www.linkedin.com/jobs/search/?keywords=${s.encoded}&location=London%2C+United+Kingdom&f_TPR=r86400&position=1&pageNum=0`;
      console.log(`  LinkedIn: ${s.q}`);
      await page.goto(url, { timeout: 30000, waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(3000);
      const currentUrl = page.url();
      if (currentUrl.includes('authwall') || currentUrl.includes('/login') || currentUrl.includes('/checkpoint')) {
        console.log(`  -> Auth wall, trying guest API...`);
        const apiUrl = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${s.encoded}&location=London%2C+United+Kingdom&f_TPR=r86400&start=0`;
        await page.goto(apiUrl, { timeout: 20000, waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(2000);
      }
      const cards = await page.$$eval(
        '.jobs-search__results-list li, .job-search-card, [class*="job-search-card"], .base-card',
        els => els.slice(0, 20).map(el => ({
          title:    el.querySelector('h3, .base-search-card__title')?.textContent?.trim() || '',
          company:  el.querySelector('h4, .base-search-card__subtitle')?.textContent?.trim() || '',
          location: el.querySelector('.job-search-card__location, .base-search-card__metadata')?.textContent?.trim() || '',
          url:      el.querySelector('a[href*="/jobs/view"]')?.href || '',
        }))
      ).catch(() => []);
      for (const c of cards) {
        const key = `${c.title}|${c.company}`.toLowerCase();
        if (!seen.has(key) && isGoodRole(c.title, c.company)) {
          seen.add(key);
          roles.push({ company: c.company, role: c.title, location: c.location || 'London, UK', url: c.url, platform: 'LinkedIn', date_found: new Date().toISOString().slice(0,10), fit_score: fitScore(c.title), source: `linkedin:${s.q}` });
        }
      }
      console.log(`    -> ${cards.length} cards, running total: ${roles.length}`);
    } catch(e) { console.log(`    -> Error: ${e.message}`); }
    await page.waitForTimeout(2000);
  }
}

async function scrapeOtta(page, roles) {
  for (const q of ['FP%26A', 'strategic%20finance']) {
    try {
      console.log(`  Otta: ${decodeURIComponent(q)}`);
      await page.goto(`https://app.otta.com/jobs/search?query=${q}&location=london`, { timeout: 30000, waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(5000);
      const cards = await page.$$eval(
        '[data-testid="job-card"], .job-card, [class*="JobCard"], article',
        els => els.slice(0, 20).map(el => ({
          title:   el.querySelector('h2, h3, [class*="title"], [class*="Title"]')?.textContent?.trim() || '',
          company: el.querySelector('[class*="company"], [class*="Company"], p')?.textContent?.trim() || '',
          url:     el.querySelector('a')?.href || '',
        }))
      ).catch(() => []);
      const seen = new Set();
      for (const c of cards) {
        const key = `${c.title}|${c.company}`.toLowerCase();
        if (!seen.has(key) && isGoodRole(c.title, c.company)) {
          seen.add(key);
          roles.push({ company: c.company, role: c.title, location: 'London, UK', url: c.url, platform: 'Otta', date_found: new Date().toISOString().slice(0,10), fit_score: fitScore(c.title), source: `otta:${decodeURIComponent(q)}` });
        }
      }
    } catch(e) { console.log(`    -> Otta error: ${e.message}`); }
    await page.waitForTimeout(2000);
  }
}

async function scrapeVCJobs(page, roles, name, url) {
  try {
    console.log(`  ${name}: ${url}`);
    await page.goto(url, { timeout: 30000, waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4000);
    const cards = await page.$$eval(
      'tr, li, [class*="job"], [class*="Job"], [class*="role"], [class*="Role"], article, .position',
      els => els.slice(0, 100).map(el => ({
        title:   el.querySelector('a, h2, h3, td:first-child, [class*="title"]')?.textContent?.trim() || '',
        company: el.querySelector('[class*="company"], [class*="Company"], td:nth-child(2)')?.textContent?.trim() || '',
        url:     el.querySelector('a')?.href || '',
        text:    el.textContent?.trim().toLowerCase().substring(0, 300),
      }))
    ).catch(() => []);
    const seen = new Set();
    for (const c of cards) {
      if (!c.title) continue;
      const t = c.title.toLowerCase();
      const txt = c.text || '';
      const isFinance = KEEP_KEYWORDS.some(k => t.includes(k) || txt.includes(k));
      if (!isFinance || !isGoodRole(c.title, c.company || name)) continue;
      const key = `${c.title}|${c.company}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      roles.push({ company: c.company || `${name} portfolio`, role: c.title, location: 'Unknown', url: c.url || url, platform: name, date_found: new Date().toISOString().slice(0,10), fit_score: fitScore(c.title), source: name.toLowerCase() });
    }
    console.log(`    -> kept ${seen.size} matching roles`);
  } catch(e) { console.log(`    -> ${name} error: ${e.message}`); }
}

async function scrapeWellfound(page, roles) {
  try {
    console.log(`  Wellfound...`);
    await page.goto('https://wellfound.com/role/l/finance/london', { timeout: 30000, waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(5000);
    const cards = await page.$$eval(
      '[data-test="StartupResult"], [class*="startup"], article, .styles_component__',
      els => els.slice(0, 30).map(el => ({
        title:   el.querySelector('[class*="role"], [class*="Role"], h2, h3')?.textContent?.trim() || '',
        company: el.querySelector('[class*="company"], [class*="Company"], h4, strong')?.textContent?.trim() || '',
        url:     el.querySelector('a')?.href || '',
      }))
    ).catch(() => []);
    const seen = new Set();
    for (const c of cards) {
      const key = `${c.title}|${c.company}`.toLowerCase();
      if (!seen.has(key) && isGoodRole(c.title, c.company)) {
        seen.add(key);
        roles.push({ company: c.company, role: c.title, location: 'London, UK', url: c.url, platform: 'Wellfound', date_found: new Date().toISOString().slice(0,10), fit_score: fitScore(c.title), source: 'wellfound' });
      }
    }
  } catch(e) { console.log(`    -> Wellfound error: ${e.message}`); }
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────

async function main() {
  const today = new Date().toISOString().slice(0,10);
  console.log(`Starting job scan ${today}...`);
  const browser = await chromium.launchPersistentContext(PROFILE_PATH, {
    headless: true,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  });
  const page = await browser.newPage();
  const roles = [];
  try {
    console.log('\n=== LinkedIn ===');
    await scrapeLinkedIn(page, roles);
    console.log('\n=== Otta ===');
    await scrapeOtta(page, roles);
    console.log('\n=== VC Boards ===');
    await scrapeVCJobs(page, roles, 'Index Ventures', 'https://jobs.indexventures.com');
    await scrapeVCJobs(page, roles, 'Balderton',      'https://jobs.balderton.com');
    await scrapeVCJobs(page, roles, 'Atomico',        'https://jobs.atomico.com');
    console.log('\n=== Wellfound ===');
    await scrapeWellfound(page, roles);
  } finally {
    await browser.close();
  }

  // Dedup and sort by fit score
  const deduped = roles
    .filter((r, i, arr) => {
      const key = `${r.role}|${r.company}`.toLowerCase();
      return arr.findIndex(x => `${x.role}|${x.company}`.toLowerCase() === key) === i;
    })
    .sort((a, b) => (b.fit_score || 0) - (a.fit_score || 0));

  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(deduped, null, 2));
  console.log(`\nDONE: ${deduped.length} fresh roles saved to ${OUTPUT_PATH}`);
  deduped.slice(0, 15).forEach((r, i) => {
    console.log(`${i+1}. [${r.fit_score}] ${r.company} — ${r.role} (${r.platform})`);
    if (r.url) console.log(`   ${r.url}`);
  });
}

main().catch(e => { console.error('FATAL:', e); process.exit(1); });
