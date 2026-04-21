# job-search-kit 🎯

Playwright-powered job search automation. Scrapes LinkedIn, Otta, Wellfound, and VC job boards daily, fills out job applications on Ashby/Greenhouse/Workday, and tracks everything in a CSV.

Built for London tech/startup finance roles — but easy to adapt for any role type or location.

## What's included

| File | What it does |
|------|-------------|
| `scan_jobs.js` | Scrapes job boards for fresh roles matching your keywords |
| `apply.js` | Playwright harness that auto-fills applications on Ashby, Greenhouse, Workday |
| `tracker.js` | CLI to log, search, update, and list applications |
| `applicant.example.json` | Template for your personal details |

## Setup

### 1. Install dependencies
```bash
npm install
npx playwright install chromium
```

### 2. Set up your applicant profile
```bash
cp applicant.example.json applicant.json
# Edit applicant.json with your real details and resume path
```

### 3. Set up your browser profile (important for LinkedIn)
LinkedIn requires being logged in. Create a persistent profile:
```bash
npx playwright open --browser chromium --user-data-dir ./my-profile https://linkedin.com
```
Log in manually, then close. The `my-profile/` directory now holds your session. The scan script uses it automatically.

### 4. Configure `scan_jobs.js`
Open `scan_jobs.js` and edit the top section:
- `KEEP_KEYWORDS` — job title keywords you want to match
- `SKIP_TITLE_KEYWORDS` — titles to exclude
- `SKIP_AGENCIES` — recruiter names to filter out
- `APPLIED_COMPANIES` — companies you've already applied to

Also update the LinkedIn search queries to match your target roles.

## Daily scan
```bash
node scan_jobs.js
```
Outputs a `fresh_roles_YYYY-MM-DD.json` with ranked roles sorted by fit score.

## Tracking applications

### Add a role
```bash
node tracker.js add \
  --company "Acme Corp" \
  --role "Head of Finance" \
  --url "https://jobs.acme.com/123" \
  --platform Greenhouse \
  --priority high \
  --fit-score 85 \
  --source linkedin
```

### Search your tracker
```bash
node tracker.js search "acme"
node tracker.js search "head of finance"
```

### List by status
```bash
node tracker.js list --status target
node tracker.js list --priority high
```

### Update after applying
```bash
node tracker.js update --id acme-head-of-finance-123 --status applied --date-applied 2026-04-21
```

## Applying to a role

Point the harness at the official job page:
```bash
node apply.js "https://jobs.acme.com/apply/123"
```

To actually submit (review carefully first!):
```bash
node apply.js "https://jobs.acme.com/apply/123" --submit
```

Run headless:
```bash
HEADLESS=1 node apply.js "https://jobs.acme.com/apply/123"
```

## Platform support
- **Ashby** — best supported (profile fields, resume upload, location, work auth)
- **Greenhouse** — strong support (common fields, resume, work auth, demographic skipping)
- **Workday** — conservative/basic support

## Status values
- `target` — worth reviewing
- `queued` — ready to apply
- `applied` — submitted
- `blocked` — needs manual intervention
- `skip` — passing on this one
- `duplicate` — duplicate of another entry

## Tips
- Run the scan daily during active job search — `last 24h` filter on LinkedIn catches fresh postings before they get crowded
- Don't just mass-apply — the tracker's fit score is a rough guide; still read the JD
- The browser profile keeps you logged in to LinkedIn, Wellfound etc. — don't delete it
- Add companies to `APPLIED_COMPANIES` as you apply so you don't get duplicates in future scans
