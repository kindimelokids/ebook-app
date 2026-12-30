# CI: reading a run without `gh`

`workflows/test.yml` runs `npm ci`, `npx tsc --noEmit`, `npm test` and `npm run build` on `ubuntu-latest`
for every push to `master` or `card/**` (no `pull_request` trigger: it would run a card's commit twice).
Every AI key is empty; no secret is read. The Node version used is a `Node version` notice (step 3 below).

The repository is **public** (checked 2026-12-30: an unauthenticated `GET /repos/kindimelokids/ebook-app`
returned 200), so the Actions API answers without a login. Unauthenticated calls are limited to 60 an hour:
poll every 2 minutes or more.

```sh
API=https://api.github.com/repos/kindimelokids/ebook-app
# 1. The branch's latest run: its id, status (queued/in_progress/completed), conclusion and page.
curl -s "$API/actions/runs?branch=card/<id>&per_page=1" |
  node -e 'const r=JSON.parse(require("fs").readFileSync(0)).workflow_runs[0];
    console.log(r.id, r.head_sha.slice(0,7), r.status, r.conclusion, r.html_url, r.run_started_at, r.updated_at)'
# 2. Which step failed.
curl -s "$API/actions/runs/<run-id>/jobs" |
  node -e 'for (const j of JSON.parse(require("fs").readFileSync(0)).jobs) for (const s of j.steps)
    console.log(j.name, "|", s.name, "|", s.conclusion)'
# 3. The notices and error lines GitHub kept (the job id is in step 2's `jobs[].id`).
curl -s "$API/check-runs/<job-id>/annotations"
```

Full logs (`/actions/runs/<run-id>/logs`) need a login. **A red Test step names only the step:** which test
failed and its first error are in the log alone, so they need the owner's browser (the run's `html_url`).

A green run does NOT cover:
- the schema-copy check (`test/book-schema-copy.test.ts`): it skips, as no `../knowledge-repo` is on the runner;
- real Typst: it is stubbed, and the real-engine tests in `test/render.test.ts` skip (no Typst, no fonts);
- every suite listed in `tests/PENDING`: `npm test` skips them.

The run time is `updated_at` minus `run_started_at` of a completed run.
A run for a commit is also at `$API/commits/<sha>/check-runs`.
