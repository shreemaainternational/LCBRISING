# Premium reporting worker (staging candidate)

Extends the existing CRM reporting module without modifying its existing database,
routes or scheduled jobs. Reads existing club-scoped `service_activities`,
`activities`, `members`, and `clubs` via Supabase REST. Explicitly preserves
the distinction between CRM submission and the imported Portal status.
The portal's native account webpage is not a service-activity API; the existing
lions-auto orchestrator only pulls district/club/member/officer/award records.
Use the existing authorized CSV/Excel import or an approved official service
activity feed upstream. Do not provide website login URLs as token endpoints,
scrape hidden Salesforce endpoints, store browser credentials, or bypass MFA.
The importer currently converts blanks to zero, uses title/date matching without
club scoping, and marks a record with any portal ID as submitted; fix these
before enabling unattended activity import, with regression tests. The worker
does not trust that CRM status and flags disputes.

## Configuration and execution
Install Python 3.11+, dependencies, LibreOffice and appropriate fonts on a
private worker host. Set server-side `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
and `REPORT_CLUB_ID` (exact UUID, not portal ID; verify club in CRM). Never put
secrets or actual club data in GitHub. The service key has broad privileges;
restrict runtime and output access. Prefer an explicitly scoped read-only
database role/gateway before production enablement. Set file permissions 0700
on output and config. Branding config JSON (server-owned):
```json
{"club_id":"<CRM UUID>","club_name":"<club name>","hierarchy":"<district/region/zone/club number>","international_logo":"/private/brand/international.png","district_logo":"/private/brand/district.png","chair":"<chair>","secretary":"<secretary>","president":"<president>"}
```
Run:
```sh
python -m pip install -r automation/reporting/requirements.txt
cd automation/reporting
python -m unittest -v
python worker.py --brand /private/brand.json --start 2026-07-01 --end 2027-06-30 --output /private/reports
```
A private scheduler can invoke the worker daily once the upstream activity
import completes; no schedule is activated by this branch. Use a single-worker
lock (e.g. flock) and alert on non-zero exits. The worker publishes a versioned
directory and atomically replaces LATEST only after generation and PDF
page-count validation. A JSON snapshot and manifest preserve provenance.
Offline test runs use --snapshot and optionally --docx-only. No data is written
to the CRM or Lion Portal. No files are placed in the existing public reports
bucket. Do not use that bucket to store private evidence or financial forms.

## Scope and pending integration
The 44-page pack includes 30 activity slots and 14 report categories; extra
records appear in a supplementary file and the master register (not discarded).
Photos are selected from exactly linked CRM records and restricted to the same
Supabase project's existing public storage URLs; absent/private/unavailable
photos leave frames blank. Portal-only photos need an approved export or feed
and verified association with the SA ID; private storage needs an authenticated
scoped media adapter. No generated or generic photographs are used as evidence.
Narratives use stored source text, not invented AI content. The report source
snapshot preserves full descriptions; form text is bounded for layout.
Drafts and CRM-only records are excluded from service totals. Missing or
ambiguous zeros remain unknown, known subtotals are not official totals.
Governance/dues/training/meeting/portfolio/budget forms leave unsupported
details pending. Membership movement, finance ledger, LCIF recognition,
minutes, visits, approved plans and official portal aggregates still need
explicit scoped adapters and reconciliation before production. The CRM reports
UI/download/approval integration is not yet implemented; existing public
downloads must not be used for this pack. Officer names are server configuration
and must be verified for each term. The output is draft, not an official filing.

## Production acceptance gates
1. Confirm authorized activity/media feed and portal terms; no portal writes.
2. Test actual CRM schema/RLS and club UUID on isolated staging; prevent any
   other-club data access and validate photos against authorized storage.
3. Add scoped finance / governance data sources, officer approval, private
   artifact download links, and verified portal club/aggregate snapshot.
4. Bind scheduler to existing sync success, secure credentials, recovery
   alerts and run-lock. Validate 44 pages, master and supplementary files.
5. Compare against the club's official totals and review all unknowns. Enable
   production only after explicit approval. Review previous versions; do not
   overwrite approved snapshots.
