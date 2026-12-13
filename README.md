# Performant-Web/ci

Reusable GitHub Actions for testing WordPress plugins on production-like stacks.

| Piece | What it does |
| --- | --- |
| [`wp-stack.yml`](#wp-stackyml-reusable-workflow) | Reusable workflow: a plugin's tests on every PHP and WordPress version entry, on production-like stacks, with every log uploaded |
| [`wp-matrix`](#wp-matrix) | Builds that workflow's test matrix: version entries crossed with stack variants |
| [`wp-stack`](#wp-stack) | Starts the stack: wp-env with MariaDB or MySQL, optional Redis, test accounts, MCP tool servers, full logs |
| [`failure-annotations`](#failure-annotations) | Turns a failed job's relevant log lines into error annotations, with credentials redacted |
| [`ci-plan`](#ci-plan) | Decides what a plugin's CI runs for an event, so docs-only changes and quiet nights cost little |
| [`wporg-readiness`](#wporg-readiness) | Checks a release zip for what a WordPress.org plugin reviewer would reject |

Licensed GPL-2.0-or-later. Security reports: see [SECURITY.md](SECURITY.md).

## Pin by full commit SHA

Always reference this repo by a full 40-character commit SHA, never a branch or tag. Add the date in a comment:

```yaml
uses: Performant-Web/ci/.github/workflows/wp-stack.yml@<40-character sha> # main, 2026-12-10
```

A SHA can't move, so a change here reaches your CI only when you bump the pin. Let Dependabot propose the bumps:

```yaml
# .github/dependabot.yml
version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
```

Inside the repo, the pieces load each other with GitHub's `$/` self-reference syntax, so a pinned workflow always uses actions from the same commit.

## A plugin's CI

```yaml
jobs:
  stack:
    permissions:
      contents: read
      pull-requests: read # skip-docs-only lists the PR's files
    uses: Performant-Web/ci/.github/workflows/wp-stack.yml@<sha>
    with:
      skip-docs-only: true
      companions: '{"*": ["https://downloads.wordpress.org/plugin/woocommerce.11.3.1.zip"]}'
      fixtures-command: npm run fixtures:{size}
      test-command: npm run test:php && npm run test:e2e

  plugin-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<sha>
      - run: npm run dist && (cd dist && zip -qr my-plugin.zip my-plugin)
      - uses: Performant-Web/ci/.github/actions/wporg-readiness@<sha>
        with:
          zip: dist/my-plugin.zip
```

## wp-stack.yml (reusable workflow)

One job builds the matrix (`wp-matrix`), then one job per entry starts the stack (`wp-stack`), runs your tests, collects every log and uploads them, with credentials stripped.

| Input | Default | |
| --- | --- | --- |
| `test-command` | required | Runs the tests. Gets `WP_STACK_ENTRY` (the matrix entry, JSON), `WP_STACK_REPORT` (the stack report's path) and `WP_STACK_DIR` (`accounts/`, `bin/`, `logs/`). |
| `versions` | `""` | JSON version entries (see [Version entries](#version-entries)). Empty: the defaults. |
| `versions-file` | `""` | Path in your repo of a JSON file with the version entries, used when `versions` is empty. |
| `mode` | `""` | `pr`, `push` or `nightly`. Empty: `nightly` for scheduled and manual runs, else `pr`. |
| `companions` | `{}` | JSON: plugin zips per version entry name, `"*"` for the rest. |
| `fixtures-command` | `""` | Builds the fixture after start; `{size}` becomes `small` or `large`. |
| `skip-docs-only` | `false` | On a docs-only PR (`ci-plan`), every matrix job reports its name and skips its steps. Needs `pull-requests: read`. |
| `drafts-most-common-only` | `false` | On a draft PR, only `most-common` tests; the other entries report their names and skip their steps. Also trigger on `ready_for_review`. |
| `skip-reason` | `""` | When set, every matrix job reports this and skips its steps. |
| `working-directory` | `.` | Folder with `.wp-env.json` and `package.json`. |
| `playwright` | `true` | Check Chrome stable for Playwright before the tests. |
| `node-version` | `22` | |
| `timeout-minutes` | `0` | Per matrix job. 0: 20 minutes for the small fixture, 30 for the large. |

Output: `matrix`, the matrix that ran.

Required checks: matrix jobs are named `tests (<entry name>)`, for example `stack / tests (most-common)` when the calling job is `stack`. Jobs never skip by a job-level `if`, because GitHub reports a skipped job as passing; they report their name and skip their steps instead.

### Version entries

Each entry is a PHP and WordPress version pair: `{"name": "...", "phpVersion": "8.3", "core": null}`. `core` is a wp-env core source: `null` for the latest stable release, a zip URL, or `WordPress/WordPress#master`. Pass an array, or an object with a `"matrix"` array. One entry must be named `most-common`: pushes and draft PRs run only that one.

The defaults are in [`.github/actions/wp-matrix/versions.json`](.github/actions/wp-matrix/versions.json):

| Name | PHP | WordPress |
| --- | --- | --- |
| `oldest-supported` | 8.0 | 6.8 |
| `most-common` | 8.3 | latest |
| `newest` | 8.5 | trunk |

## wp-matrix

Crosses the version entries with the stack variants in [`variants.json`](.github/actions/wp-matrix/variants.json):

| Mode | Runs | Fixture |
| --- | --- | --- |
| `pr` | every version entry on the default stack: MariaDB (wp-env's), no object cache | small |
| `push` | `most-common` on the default stack: the PR ran every entry on the same code | small |
| `nightly` | the same as `pr`, plus MySQL 8.0, MySQL 8.4, a Redis object cache and a 128M `memory_limit` host on `most-common` | large |

Inputs: `mode`, `companions` and `versions`, as above. Output: `matrix`.

Companion plugins are given per version entry, because new releases drop old WordPress versions. For example, Action Scheduler 4.1.0 is the last release that runs on WordPress 6.8.

## wp-stack

Starts wp-env with a development site on 8888 and a tests site on 8889, both on the same stack.

| Input | Default | |
| --- | --- | --- |
| `php` | required | PHP version, e.g. `8.3`. |
| `core` | `""` | wp-env core source; empty for the latest stable release. |
| `db` | `mariadb` | `mariadb`, `mariadb-<version>`, `mysql-8.0` or `mysql-8.4`. |
| `object-cache` | `none` | `none` or `redis`. |
| `memory` | `256M` | PHP `memory_limit`, as a host's php.ini sets it. |
| `plugins` | `[]` | JSON array of extra plugin zips or paths. |
| `fixtures-command` | `""` | Builds the fixture after start; `{size}` becomes `size`. |
| `size` | `small` | `small` or `large`. |
| `accounts` | `true` | An account per role on both sites. |
| `agent-tools` | `true` | MCP servers and `$WP_STACK_DIR/mcp.json` for an AI coding agent. Needs `accounts`. |
| `query-monitor` | `4.1.2` | Query Monitor on the development site; empty for none. |
| `working-directory` | `.` | |
| `name` | `""` | Entry name, for the job summary. |

Output: `report`, the stack report's path.

1. **Database:** MariaDB as wp-env ships it, a given MariaDB version, or MySQL 8.0 or 8.4. wp-env only runs MariaDB, so the action tags the official `mysql:8.x` image (pinned by digest) as a MariaDB version that doesn't exist, and wp-env uses that local image. MySQL keeps its default `caching_sha2_password` authentication, as production does; the action adds the matching client plugin to wp-env's CLI images rather than weaken the server.
2. **Object cache:** with `redis`, a `redis:7.4-alpine` container (pinned by digest) joins wp-env's network, and the Redis Object Cache plugin's drop-in is copied into each site, as hosts install it. Each site has its own Redis database.
3. **Memory:** `memory_limit` is set in php.ini for the web servers and WP-CLI on both sites. wp-env's images would otherwise keep PHP's 128M default.
4. **Companion plugins:** added to the repo's own `.wp-env.json` plugins, then activated again on both sites with WP-CLI, because wp-env's own activation can stop silently. If activation fails, the job stops with WP-CLI's error.
5. **Fixture:** runs the fixture command for the entry's size.
6. **Accounts:** one user per role on both sites (administrator, editor, author, subscriber, and shop_manager when WooCommerce provides it), each with a random password, a REST application password and a Playwright `storageState`, new every run.
   - Credentials live in `$WP_STACK_DIR/accounts/` (readable by the runner user only). `$WP_STACK_DIR/roles.json` has the same sites, URLs and usernames without credentials.
   - They are never printed: passwords are made inside the container and masked in the job log. The reusable workflow leaves any log that contains one out of the upload and fails the job (`guard.mjs`).
   - PHPUnit's install deletes the tests site's users. Run `node "$WP_STACK_DIR/bin/accounts.mjs"` from the wp-env folder to recreate them.

   ```js
   // In a Playwright test:
   const { tests } = JSON.parse( fs.readFileSync( `${ process.env.WP_STACK_DIR }/accounts/accounts.json`, 'utf8' ) );
   test.use( { storageState: tests.users.editor.storage_state } );
   ```
7. **Tool servers** (`agent-tools`): `$WP_STACK_DIR/mcp.json`, for any MCP client, with Playwright MCP logged in to the development site once per role (`playwright-<role>`) and Chrome DevTools MCP (usage statistics and CrUX lookups off). Server versions are pinned by `mcp-servers/package-lock.json`. Playwright MCP redacts the stack's credentials from its responses.
8. **Logs** (`$WP_STACK_DIR/logs`, live for the whole job; `logs/README.md` there lists them): each site's `debug.log`, web server access and error logs, the database slow query log (over 0.2 s), a Redis `MONITOR` sample, and a HAR per Playwright MCP browser. Both sites log everything and display nothing. `logs.mjs collect` copies them for upload, with cookies, authorization headers and every stack credential replaced by `[redacted]`.
9. **Stack report** (`$WP_STACK_DIR/stack.json` and the job summary): per site, the PHP, WordPress and database versions, the object cache and whether a value survives between requests, `memory_limit` as a web request and WP-CLI see it, the active plugins, the web server and the Chrome version.

**Browser:** use Google Chrome stable, preinstalled on GitHub's Ubuntu runners, with its sandbox on. Ubuntu 24.04 lets only programs with an AppArmor profile use the namespaces Chrome's sandbox needs, and Chrome stable has one; Playwright's own Chromium doesn't. In your Playwright config:

```js
use: { channel: 'chrome', launchOptions: { chromiumSandbox: true } },
```

Never `--no-sandbox`. The self-test opens `chrome://sandbox` through every layer.

Not yet supported: Memcached, nginx, multisite.

## failure-annotations

When a job fails, writes each failed step's last relevant lines (PHPUnit, Playwright and `node:test` failures, else its last lines) and the PHP fatals in the job's debug logs as error annotations, with credentials redacted. Anyone, or any tool, can then read why a job failed through the check-runs API without downloading logs.

| Input | Default | |
| --- | --- | --- |
| `steps` | required | `${{ toJSON(steps) }}`. Steps without an `id` aren't in it. |
| `logs-dir` | `$RUNNER_TEMP/failure-logs` | Each covered step writes its output to `<logs-dir>/<step id>.log`. |
| `debug-dir` | `""` | Searched for WordPress debug logs. |
| `stack-dir` | `$WP_STACK_DIR` | The stack folder, for its credentials. |

## ci-plan

What a plugin's CI runs for the event. Outputs `mode`, `docs-only`, `github-changed` and `reason`.

| Event | Plan |
| --- | --- |
| Pull request | `pr`. When every changed file is Markdown, `docs/` or `research/`, `docs-only` is `true`: jobs still run and report their names, so required checks are met, but skip their work. `readme.txt` is not docs. |
| Push to `main` | `push`: lint and the `most-common` stack. |
| Schedule | `nightly` if `main` changed since the last successful scheduled run, and on `weekly-day` regardless (new WordPress and PHP releases); otherwise `skip`. |
| Manual | `nightly`. |

Inputs: `weekly-day` (UTC weekday, default `1`, Monday) and `token`. The calling job needs `pull-requests: read` and `actions: read`; if the API can't be read, the plan runs more, never less.

## wporg-readiness

A deterministic scan of the exact release zip: headers and readme, a zip audit (development files, `.distignore`, minified files without source), and a code scan (ABSPATH checks, heredoc and short tags, global PHP settings, bundled core libraries, remote assets, premium code, update checkers, "powered by" output, and outbound hosts against the readme's "External services"). The rules are `RULES` in [`readiness.mjs`](.github/actions/wporg-readiness/readiness.mjs). Run Plugin Check on the same build beside it.

Bundled libraries under `vendor/`, `vendor-prefixed/` (Strauss) or `node_modules/` are third-party code: the first-party code rules (ABSPATH, heredoc, short tags, PHP settings, "powered by") skip them, while the zip audit, bundled core libraries, remote assets and outbound hosts still apply.

| Input | Default | |
| --- | --- | --- |
| `zip` | required | The release zip, holding one folder named for the slug. |
| `config` | `.wporg-readiness.json` | Optional: `{"bannedTags": [...], "allowedHosts": [...]}`. |
| `distignore` | `.distignore` | Nothing it excludes may be in the zip. |

## ops/: the org-wide jobs

The org's recurring jobs live here as workflows under `.github/workflows/` with their scripts under `ops/` (factory#328): this repo is public, so their minutes are free, and nothing private is checked out. Each is a plain script first; a model runs only where judgement is needed, and never for these. They read every repo through the agent app and post to the factory.

- **`alarms.yml`** (factory#313): every 30 minutes, `ops/alarms.mjs` checks six rules across the org (main red over 2 h; the developer failing or idle with `ready` work; a keep-list path merged without `mike-approved`; a release failed or stuck; a secret or critical security alert; the nightly crawl below found a page missing or failing on the live site) and keeps one `alarm` issue per tripped rule and repo in the factory, assigned to Mike. It comments only when the evidence changes, and closes the issue when the rule clears. Thresholds, with a comment each: `ops/alarms.rules.json`. Cancelled and skipped runs are neither pass nor fail.

- **`crawl.yml`** (website#110): nightly. `ops/crawl.mjs` fetches the live sitemap, requests every URL once (one at a time, a second apart, our own User-Agent) and compares with the URLs it knew the night before, which travel from run to run as an artifact. A page missing from the sitemap, a URL that doesn't answer 200, or a canonical that now points elsewhere is a problem, and stays one every night until it is fixed or the path is in the website's `content/plan/removed.txt`; alarm rule 6 reads the result. No AI. Settings: `ops/crawl.rules.json`.

- **`planner.yml`** (factory#328 step 2): daily. `ops/planner-gate.mjs` counts each plugin's unclaimed `ready` issues against its depth (`ops/planner.rules.json`: Cron Manager 10; 3D viewer, PDF invoices and activity log 6) and applies Mike's plain "yes" on `proposed` issues itself. Only when a queue is below depth, or Mike's answer needs folding into an issue, does the second job run Opus with `factory/prompts/planner.md`; its run report lands on factory#334.
- **`digest.yml`** (factory#328 step 2): daily at 08:38 Toronto (two UTC crons, 12:38 and 13:38; `ops/digest-gate.mjs` runs only the one that is 08:xx in Toronto, so DST needs no edit; a dispatch with `force` always runs). The script gathers every fact and writes Mike's whole morning brief in the layout of the "Today" issue (factory#358), every section always present ("none" when empty) and no model-written prose: Alarms · Needs you (PRs waiting for him, needs-human, open `**For Mike:**` asks, p0; an ask about pull requests drops out once they are all merged or closed) · Forum ("none new" when the feeds had nothing) · Content to preview (open website PRs with their Cloudflare preview link) · Request indexing (sitemap URLs whose `lastmod` is in the window, to paste into Search Console) · Shipped (ending with Removed URLs: "not checked yet" until the nightly crawl of ci#13 feeds it) · In flight (one row per lane from `lanes` in the rules: open PRs, issues being worked on, issues ready, and the next ready issue) · Working / not (merged count, `main` green, the contact form; failed runs on main and unfinished agent runs) · Traffic (Cloudflare Web Analytics page views, this week vs last; needs `CF_ANALYTICS_TOKEN`, `CF_ACCOUNT_ID` and `CF_WEB_ANALYTICS_SITE_TAG`; Search Console joins with sitesignals#1) · Spend and minutes (with the scorecard's link). `ops/brief-post.sh` rewrites the body of the factory issue "Today" (`brief` in the rules; a Claude task renders Mike's doc from it) and adds a one-line "Brief for <date> ready" comment, so the link never changes and the edit history keeps past days. It also refreshes `STATUS.md` through a low-risk PR. Only when there are new forum threads does the second job run Sonnet with `factory/prompts/daily-digest.md`, for at most two reply drafts. Rules: `ops/digest.rules.json`.
- **`effort.yml`** (factory#385): daily, no AI. `ops/effort.mjs` reads the run report each developer run leaves on its PR or issue (`<!-- agent-run -->`) and joins it to the workflow run. Each day it appends a row to the what-broke table in the log issue's body (`log` in `ops/effort.rules.json`) for a run that failed, was reworked, ended without a PR, was picked again and again, or waited a long time; it never changes a row that is there, so Why and Fix are a person's to fill in. On Mondays (or a dispatch with `rollup`) it posts the week's rollup on the same issue: effort units by repo and by issue, per merged PR, the heavy 20% of runs and those above twice the median. One effort unit is $1 of tokens at list price, a relative measure. The repos are listed in the rules file until `repos.yml` exists (factory#386).

The scripts are tested against recorded API responses in `ops/fixtures/` (`node --test ops`).

**A new repo needs nothing in the digest** (factory#386). `digest.yml` lists the org's repos from the API with the agent app's token, so a repo is covered from the day the app can see it, and the brief's body ends with the repos it read. `lanes` in `ops/digest.rules.json` only groups the In flight table; a repo in no lane shows under Other. Under In flight there is also a **Developers** table: a row per repo that has a `developer.yml`, with its `ready` and `agent-working` counts, its open agent PRs, how long ago its last run started and its last three runs (the issue each worked on, the effort units of its run report, and the conclusion when it is not a success). So the task that renders Mike's doc needs to read the factory only.

## Running the tests locally

Unit tests (Node 22; `wporg-readiness` also needs `zip` and `unzip`):

```sh
node --test '.github/actions/*/*.test.mjs' '.github/scripts/*.test.mjs' 'ops/*.test.mjs'
```

The live self-tests build real stacks on GitHub's runners: `wp-stack-selftest.yml` runs a probe plugin (`tests/wp-stack/probe`) through the reusable workflow and checks every stack report against its matrix entry, and `failure-annotations-selftest.yml` fails on purpose and reads the annotations back. They run on pull requests that touch the stack, weekly, and by hand.

## Changes

Every change here runs in other repos' CI, so every pull request needs the maintainer's approval (`mike-approved`) before it can merge. Contributions are welcome; workflows from forks run only after approval.
