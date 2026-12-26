// The alarms (alarms.yml; factory#313, DECISIONS row 86): one rule-based pass
// every 30 minutes, no AI. Each tripped rule is one open issue labelled
// `alarm` in the factory, assigned to Mike, deduplicated by rule and repo. It
// gets a new comment only when its evidence changes (at most every
// repeatHours), and closes itself with a comment when the rule clears.
// Thresholds: ops/alarms.rules.json.
//
// The evaluate* functions and reconcile() are pure; collectRepo() and run()
// take an `api` function, so the tests feed them recorded fixtures
// (ops/fixtures/). main() wires the tokens.
//
// Env: READ_TOKEN (the agent app's: reads every repo), WRITE_TOKEN (the agent
// app's, issues write on HOME), SECURITY_TOKEN (optional: alerts), ORG, HOME
// (owner/repo where the issues live), CRAWL_RESULT (optional: the nightly
// crawl's result.json, rule 6), GITHUB_STEP_SUMMARY.

import { readFileSync } from 'node:fs';

export const RULES = JSON.parse( readFileSync( new URL( './alarms.rules.json', import.meta.url ), 'utf8' ) );
export const LABEL = 'alarm';
// Cancelled and skipped runs are neither pass nor fail (factory#328).
const BAD = new Set( [ 'failure', 'timed_out', 'startup_failure' ] );
const hours = ( ms ) => Math.round( ms / 36e5 * 10 ) / 10;
const ago = ( at, now ) => hours( now - new Date( at ) );

// One tripped rule for one repo: { key, title, body, hash, next }. `hash`
// says whether the evidence changed; `next` is the likely next step.
function alarm( rule, repo, title, lines, next ) {
	const body = lines.join( '\n' );
	return { key: `${ rule }:${ repo }`, rule, repo, title: `Alarm: ${ title } (${ repo.split( '/' )[ 1 ] })`, body, next, hash: hashOf( body ) };
}

export function hashOf( text ) {
	let h = 0;
	for ( const c of String( text ) ) {
		h = ( h * 31 + c.codePointAt( 0 ) ) >>> 0;
	}
	return h.toString( 16 );
}

// Rule 1. `runs` are the completed workflow runs on main's head, any event.
// Per workflow, the newest run decides; it counts as red once it has been
// failed for `hours`.
export function evaluateMainRed( { repo, headSha, runs }, now, cfg = RULES.mainRed ) {
	const newest = new Map();
	for ( const r of runs.filter( ( x ) => x.status === 'completed' ) ) {
		const have = newest.get( r.name );
		if ( ! have || new Date( r.updated_at ) > new Date( have.updated_at ) ) {
			newest.set( r.name, r );
		}
	}
	const red = [ ...newest.values() ].filter( ( r ) => BAD.has( r.conclusion ) && ago( r.updated_at, now ) >= cfg.hours );
	if ( ! red.length ) {
		return null;
	}
	return alarm( 'main-red', repo, 'main is red', [
		`\`main\` (${ headSha.slice( 0, 7 ) }) has had a failing workflow for over ${ cfg.hours } h:`,
		...red.map( ( r ) => `- **${ r.name }**: ${ r.conclusion }, ${ ago( r.updated_at, now ) } h ago, ${ r.html_url }` ),
	], 'Open the run, fix or revert the commit that broke it. PR branches never trip this rule.' );
}

// Rule 2. `runs` are the developer workflow's completed runs, newest first.
export function evaluateDeveloper( { repo, workflowState, runs, readyCount }, now, cfg = RULES.developer ) {
	if ( workflowState !== 'active' ) {
		return null;
	}
	const done = runs.filter( ( r ) => r.status === 'completed' && r.conclusion !== 'cancelled' && r.conclusion !== 'skipped' );
	const streak = done.slice( 0, cfg.failStreak );
	const failing = streak.length >= cfg.failStreak && streak.every( ( r ) => BAD.has( r.conclusion ) );
	const lastSuccess = done.find( ( r ) => r.conclusion === 'success' );
	const idle = readyCount > 0 && ( ! lastSuccess || ago( lastSuccess.updated_at, now ) >= cfg.idleHours );
	if ( ! failing && ! idle ) {
		return null;
	}
	const lines = [];
	if ( failing ) {
		lines.push( `The last ${ cfg.failStreak } runs of \`${ cfg.workflow }\` failed:`, ...streak.map( ( r ) => `- ${ r.html_url } (${ ago( r.updated_at, now ) } h ago)` ) );
	}
	if ( idle ) {
		lines.push( `${ readyCount } \`${ cfg.readyLabel }\` issue(s) are open, and the developer has had no successful run ${ lastSuccess ? `for ${ ago( lastSuccess.updated_at, now ) } h (last: ${ lastSuccess.html_url })` : 'at all in its recent history' }.` );
	}
	return alarm( 'developer', repo, failing ? 'the developer keeps failing' : 'the developer is idle with work ready', lines,
		failing ? 'Read the newest run\'s log; the usual causes are the tool server, the image pull or the token.' : 'Check the schedule fired (Actions → developer) and that the picker found the ready issues.' );
}

// Keep-list match (factory#305): a path under a prefix, a named root file, or
// a dependency manifest anywhere.
export function onKeepList( file, cfg = RULES.guardrail ) {
	const base = file.split( '/' ).pop();
	return cfg.prefixes.some( ( p ) => file.startsWith( p ) ) || cfg.rootFiles.includes( file ) || cfg.manifests.includes( base );
}

// Rule 3. `prs` are PRs merged in the window: { number, html_url, title,
// author, files, events (labeled/unlabeled with actor and label), mergedAt }.
// `reverts` are merged PR titles, for "Revert ... (#n)".
export function evaluateGuardrail( { repo, prs, reverts = [] }, now, cfg = RULES.guardrail, approvers = RULES.approvers ) {
	const breaches = [];
	for ( const pr of prs ) {
		const touched = pr.files.filter( ( f ) => onKeepList( f, cfg ) );
		if ( ! touched.length ) {
			continue;
		}
		// Dependabot alone: manifests only (rows 65, 85), or GitHub Actions version bumps in workflow files
		// only, which RISK.md ("Dependabot") makes medium. `.github/actions/` (Docker digests) stays high.
		if ( pr.author === 'dependabot[bot]' && ( pr.files.every( ( f ) => cfg.manifests.includes( f.split( '/' ).pop() ) ) || pr.files.every( ( f ) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test( f ) ) ) ) {
			continue;
		}
		// Mike's own PR is Mike's decision: the label would only repeat it (factory#333).
		if ( approvers.includes( pr.author ) ) {
			continue;
		}
		const adds = pr.events.filter( ( e ) => e.event === 'labeled' && e.label?.name === 'mike-approved' );
		const last = adds[ adds.length - 1 ];
		if ( last && approvers.includes( last.actor?.login ) ) {
			continue;
		}
		if ( reverts.some( ( t ) => new RegExp( `^Revert\\b.*\\(#${ pr.number }\\)` ).test( t ) ) ) {
			continue;
		}
		breaches.push( { ...pr, touched, adder: last?.actor?.login ?? null } );
	}
	if ( ! breaches.length ) {
		return null;
	}
	return alarm( 'guardrail', repo, 'a keep-list path merged without Mike', [
		`Merged in the last ${ cfg.days } days, touching keep-list paths, without \`mike-approved\` from ${ approvers.join( ' or ' ) }:`,
		...breaches.map( ( b ) => `- ${ b.html_url } by ${ b.author }: ${ b.touched.slice( 0, 5 ).join( ', ' ) }${ b.touched.length > 5 ? ` (+${ b.touched.length - 5 })` : '' }${ b.adder ? `; mike-approved was added by '${ b.adder }'` : '' }` ),
	], 'Read the diff. If it is fine, add `mike-approved` to the merged PR (that clears this alarm); if not, `git revert` it, which also clears it. Then find how it passed the gate.' );
}

// Rule 4. Only for repos with the release workflow. `runs` are its completed
// runs, newest first; `tags` are { name, sha, date }.
export function evaluateRelease( { repo, hasWorkflow, runs, tags }, now, cfg = RULES.release ) {
	if ( ! hasWorkflow ) {
		return null;
	}
	const lines = [];
	const newest = runs.find( ( r ) => r.status === 'completed' && r.conclusion !== 'cancelled' && r.conclusion !== 'skipped' );
	if ( newest && BAD.has( newest.conclusion ) ) {
		lines.push( `The newest \`${ cfg.workflow }\` run failed: ${ newest.html_url } (${ newest.head_branch ?? '' }, ${ ago( newest.updated_at, now ) } h ago).` );
	}
	const re = new RegExp( cfg.tagPattern );
	for ( const t of tags.filter( ( x ) => re.test( x.name ) && ago( x.date, now ) >= cfg.stuckHours ) ) {
		const ok = runs.some( ( r ) => r.conclusion === 'success' && ( r.head_branch === t.name || r.head_sha === t.sha ) );
		if ( ! ok ) {
			lines.push( `Tag \`${ t.name }\` is ${ ago( t.date, now ) } h old and has no successful release run.` );
		}
	}
	if ( ! lines.length ) {
		return null;
	}
	return alarm( 'release', repo, 'a release failed or is stuck', lines, 'Nothing reaches users until the release gate passes. Open the run; re-run it if it was the runner, otherwise fix and tag again.' );
}

// Rule 5. `alerts` are { access, secret, dependabot, code }: lists of open
// alerts, or access=false when the token can't read them.
export function evaluateSecurity( { repo, alerts }, now, cfg = RULES.security ) {
	if ( ! alerts.access ) {
		return null;
	}
	const sev = ( a ) => ( a.security_advisory?.severity ?? a.rule?.security_severity_level ?? '' ).toLowerCase();
	const dep = alerts.dependabot.filter( ( a ) => sev( a ) === cfg.severity );
	const code = alerts.code.filter( ( a ) => sev( a ) === cfg.severity );
	if ( ! alerts.secret.length && ! dep.length && ! code.length ) {
		return null;
	}
	const lines = [];
	if ( alerts.secret.length ) {
		lines.push( `**${ alerts.secret.length } open secret-scanning alert(s)**: a credential is in the repo. Rotate it first, then remove it.`, ...alerts.secret.map( ( a ) => `- ${ a.html_url } (${ a.secret_type_display_name ?? a.secret_type ?? 'secret' })` ) );
	}
	if ( dep.length ) {
		lines.push( `**${ dep.length } critical Dependabot alert(s)**:`, ...dep.map( ( a ) => `- ${ a.html_url } (${ a.dependency?.package?.name ?? '' })` ) );
	}
	if ( code.length ) {
		lines.push( `**${ code.length } critical code-scanning alert(s)**:`, ...code.map( ( a ) => `- ${ a.html_url } (${ a.rule?.description ?? a.rule?.id ?? '' })` ) );
	}
	return alarm( 'security', repo, 'a secret or critical security alert', lines, 'Secrets: rotate, then clean. Critical alerts: merge the fix PR, or dismiss with a reason on the alert.' );
}

// Rule 6. `result` is the nightly crawl's result.json (ops/crawl.mjs,
// website#110): pages missing from the live sitemap, URLs that don't answer
// 200, a changed canonical, or a sitemap that didn't load. No result yet is
// quiet; a result older than staleHours means the crawl itself has stopped.
export function evaluateSite( { result }, now, cfg = RULES.website ) {
	if ( ! cfg.enabled || ! result ) {
		return null;
	}
	const next = 'Restore the page or fix the answer. If the removal is intended, add its path and the reason to `content/plan/removed.txt` in the website; the next nightly crawl clears this.';
	const age = ago( result.at, now );
	if ( age >= cfg.staleHours ) {
		return alarm( 'site', cfg.repo, 'the nightly page check has stopped', [
			`The nightly crawl of ${ result.site } last reported ${ String( result.at ).slice( 0, 10 ) }, over ${ cfg.staleHours } h ago, so a page could disappear unnoticed.`,
		], 'Open the `crawl` workflow in Performant-Web/ci: see why it is not running or failing, and run it by hand.' );
	}
	if ( ! result.problems?.length ) {
		return null;
	}
	const what = { missing: 'Missing from the sitemap', status: 'Not answering 200', canonical: 'Canonical changed', sitemap: 'The sitemap' };
	// No date in the text: the same problems on the next night are the same evidence, so no new comment.
	const lines = [ `The nightly crawl of ${ result.site } found ${ result.problems.length } problem(s):` ];
	for ( const [ kind, title ] of Object.entries( what ) ) {
		const found = result.problems.filter( ( p ) => p.kind === kind );
		if ( found.length ) {
			lines.push( '', `**${ title }:**`, ...found.map( ( p ) => `- ${ p.url }: ${ p.detail }` ) );
		}
	}
	return alarm( 'site', cfg.repo, 'pages missing or failing on the live site', lines, next );
}

// The issue text for a tripped rule. The marker is how a later run finds it.
export function marker( a ) {
	return `<!-- alarm key=${ a.key } hash=${ a.hash } -->`;
}
export function parseMarker( text ) {
	const m = /<!-- alarm key=([^ ]+) hash=([^ ]+) -->/.exec( text ?? '' );
	return m ? { key: m[ 1 ], hash: m[ 2 ] } : null;
}
export function issueBody( a, runUrl ) {
	return [ marker( a ), `**Rule: ${ a.rule }** · repo ${ a.repo } · run ${ runUrl }`, '', a.body, '', `**Next step:** ${ a.next }`, '',
		'This issue closes itself when the rule clears. **False alarm? Say so here**, and the weekly review turns it into a threshold change (`ops/alarms.rules.json` in Performant-Web/ci).' ].join( '\n' );
}

// What to do, given the tripped rules and the open `alarm` issues:
// { open: [alarm], comment: [{ issue, alarm }], close: [issue] }. `open` are
// { number, key, hash, lastCommentAt } from the marker in the body and the
// newest marker comment.
export function reconcile( { tripped, open }, now, cfg = RULES ) {
	const byKey = new Map( open.map( ( i ) => [ i.key, i ] ) );
	const out = { open: [], comment: [], close: [] };
	for ( const a of tripped ) {
		const have = byKey.get( a.key );
		if ( ! have ) {
			out.open.push( a );
		} else if ( have.hash !== a.hash && ago( have.lastCommentAt, now ) >= cfg.repeatHours ) {
			out.comment.push( { issue: have, alarm: a } );
		}
	}
	const still = new Set( tripped.map( ( a ) => a.key ) );
	out.close = open.filter( ( i ) => ! still.has( i.key ) );
	return out;
}

// ---- API. makeApi(token) gives api(path, opts): GET by default; paginate
// follows Link headers and returns one array; allow404 returns null.
export function makeApi( token ) {
	return async function api( path, { method = 'GET', body, allow404 = false, paginate = false } = {} ) {
		const out = [];
		let url = path.startsWith( 'http' ) ? path : `https://api.github.com/${ path }`;
		for ( ;; ) {
			const res = await fetch( url, { method, headers: { Authorization: `Bearer ${ token }`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, body: body ? JSON.stringify( body ) : undefined } );
			if ( res.status === 404 && allow404 ) {
				return null;
			}
			if ( ! res.ok ) {
				const e = new Error( `${ method } ${ path }: ${ res.status } ${ ( await res.text() ).slice( 0, 200 ) }` );
				e.status = res.status;
				throw e;
			}
			const json = res.status === 204 ? null : await res.json();
			if ( ! paginate ) {
				return json;
			}
			out.push( ...( Array.isArray( json ) ? json : json.workflow_runs ?? json.items ?? [] ) );
			const next = /<([^>]+)>; rel="next"/.exec( res.headers.get( 'link' ) ?? '' );
			if ( ! next ) {
				return out;
			}
			url = next[ 1 ];
		}
	};
}

const noAccess = ( e ) => e.status === 403 || e.status === 404;

// Every rule for one repo: { found: [alarm], securityAccess }. `sec` is the
// alerts api, or null.
export async function collectRepo( { api, sec, repo, now, rules = RULES } ) {
	const r = `repos/${ repo }`;
	const info = await api( r );
	const head = await api( `${ r }/commits/${ encodeURIComponent( info.default_branch ) }` );
	const headRuns = await api( `${ r }/actions/runs?head_sha=${ head.sha }&per_page=100`, { paginate: true } );
	const found = [];
	found.push( evaluateMainRed( { repo, headSha: head.sha, runs: headRuns }, now, rules.mainRed ) );

	const watched = rules.developer.repos ?? [ rules.developer.repo ];
	if ( watched.includes( repo ) ) {
		const wf = await api( `${ r }/actions/workflows/${ rules.developer.workflow }`, { allow404: true } );
		if ( wf ) {
			const runs = ( await api( `${ r }/actions/workflows/${ rules.developer.workflow }/runs?per_page=30` ) ).workflow_runs;
			const ready = await api( `${ r }/issues?state=open&labels=${ rules.developer.readyLabel }&per_page=100`, { paginate: true } );
			found.push( evaluateDeveloper( { repo, workflowState: wf.state, runs, readyCount: ready.filter( ( i ) => ! i.pull_request ).length }, now, rules.developer ) );
		}
	}

	const since = now - rules.guardrail.days * 864e5;
	const closed = await api( `${ r }/pulls?state=closed&sort=updated&direction=desc&per_page=50` );
	const merged = closed.filter( ( p ) => p.merged_at && new Date( p.merged_at ) >= since );
	const prs = [];
	for ( const p of merged ) {
		const [ files, events ] = await Promise.all( [
			api( `${ r }/pulls/${ p.number }/files?per_page=100`, { paginate: true } ),
			api( `${ r }/issues/${ p.number }/events?per_page=100`, { paginate: true } ),
		] );
		prs.push( { number: p.number, html_url: p.html_url, title: p.title, author: p.user?.login, mergedAt: p.merged_at, files: files.map( ( f ) => f.filename ), events } );
	}
	found.push( evaluateGuardrail( { repo, prs, reverts: merged.map( ( p ) => p.title ) }, now, rules.guardrail, rules.approvers ) );

	const rel = await api( `${ r }/actions/workflows/${ rules.release.workflow }`, { allow404: true } );
	if ( rel ) {
		const runs = ( await api( `${ r }/actions/workflows/${ rules.release.workflow }/runs?per_page=30` ) ).workflow_runs;
		const tags = [];
		for ( const t of ( await api( `${ r }/tags?per_page=10` ) ) ) {
			const c = await api( `${ r }/commits/${ t.commit.sha }` );
			tags.push( { name: t.name, sha: t.commit.sha, date: c.commit.committer.date } );
		}
		found.push( evaluateRelease( { repo, hasWorkflow: true, runs, tags }, now, rules.release ) );
	}

	const alerts = { access: false, secret: [], dependabot: [], code: [] };
	if ( sec ) {
		try {
			alerts.secret = await sec( `${ r }/secret-scanning/alerts?state=open&per_page=100`, { paginate: true } );
			alerts.dependabot = await sec( `${ r }/dependabot/alerts?state=open&severity=${ rules.security.severity }&per_page=100`, { paginate: true } );
			alerts.code = await sec( `${ r }/code-scanning/alerts?state=open&severity=${ rules.security.severity }&per_page=100`, { paginate: true } ).catch( ( e ) => ( noAccess( e ) ? [] : Promise.reject( e ) ) );
			alerts.access = true;
		} catch ( e ) {
			if ( ! noAccess( e ) ) {
				throw e;
			}
			console.log( `::notice::${ repo }: no access to security alerts (${ e.status }); rule 5 skipped (factory#200).` );
		}
	}
	found.push( evaluateSecurity( { repo, alerts }, now, rules.security ) );
	return { found: found.filter( Boolean ), securityAccess: alerts.access };
}

// The open alarm issues in HOME, with the key and newest hash from their markers.
export async function openIssues( api, home ) {
	const issues = await api( `repos/${ home }/issues?state=open&labels=${ LABEL }&per_page=100`, { paginate: true } );
	const out = [];
	for ( const i of issues ) {
		const m = parseMarker( i.body );
		if ( ! m ) {
			continue;
		}
		const comments = await api( `repos/${ home }/issues/${ i.number }/comments?per_page=100`, { paginate: true } );
		const mine = comments.filter( ( c ) => parseMarker( c.body ) );
		const last = mine[ mine.length - 1 ];
		out.push( { number: i.number, html_url: i.html_url, key: m.key, hash: last ? parseMarker( last.body ).hash : m.hash, lastCommentAt: last?.created_at ?? i.created_at } );
	}
	return out;
}

// One pass: reads every repo, reconciles, writes. Returns what it did.
export async function run( { read, sec, write, org, home, crawl = null, now = Date.now(), runUrl = '', rules = RULES } ) {
	const repos = ( await read( `orgs/${ org }/repos?per_page=100&type=all`, { paginate: true } ) )
		.filter( ( x ) => ! x.archived && ! rules.skipRepos.includes( x.full_name ) ).map( ( x ) => x.full_name );
	const tripped = [];
	let securityAccess = false;
	const summary = [ `### Alarms, ${ new Date( now ).toISOString() }`, '' ];
	for ( const repo of repos ) {
		try {
			const r = await collectRepo( { api: read, sec, repo, now, rules } );
			tripped.push( ...r.found );
			securityAccess ||= r.securityAccess;
			summary.push( `- ${ repo }: ${ r.found.length ? r.found.map( ( a ) => a.rule ).join( ', ' ) : 'quiet' }` );
		} catch ( e ) {
			console.log( `::warning::${ repo }: ${ e.message }` );
			summary.push( `- ${ repo }: could not read (${ e.message.slice( 0, 80 ) })` );
		}
	}
	const site = evaluateSite( { result: crawl }, now, rules.website );
	if ( site ) {
		tripped.push( site );
	}
	summary.push( `- live site: ${ site ? site.title : crawl ? `quiet (crawl of ${ String( crawl.at ).slice( 0, 10 ) })` : 'no crawl result yet' }` );
	if ( ! securityAccess ) {
		summary.push( '', 'Rule 5 (security alerts) has no access: give the agent app read access to Dependabot, secret-scanning and code-scanning alerts (factory#200).' );
	}
	const open = await openIssues( write, home );
	const plan = reconcile( { tripped, open }, now, rules );
	for ( const a of plan.open ) {
		const issue = await write( `repos/${ home }/issues`, { method: 'POST', body: { title: a.title, body: issueBody( a, runUrl ), labels: [ LABEL ], assignees: [ rules.assignee ] } } );
		summary.push( `- opened ${ issue.html_url } (${ a.key })` );
	}
	for ( const { issue, alarm: a } of plan.comment ) {
		await write( `repos/${ home }/issues/${ issue.number }/comments`, { method: 'POST', body: { body: `${ marker( a ) }\nStill tripped, and the evidence changed (run ${ runUrl }):\n\n${ a.body }` } } );
		summary.push( `- updated ${ issue.html_url } (${ a.key })` );
	}
	for ( const issue of plan.close ) {
		await write( `repos/${ home }/issues/${ issue.number }/comments`, { method: 'POST', body: { body: `Cleared: the rule no longer trips (run ${ runUrl }). Closing.` } } );
		await write( `repos/${ home }/issues/${ issue.number }`, { method: 'PATCH', body: { state: 'closed', state_reason: 'completed' } } );
		summary.push( `- closed ${ issue.html_url } (${ issue.key })` );
	}
	summary.push( '', `Open alarms now: ${ tripped.length }.` );
	return { repos, tripped, plan, summary: summary.join( '\n' ) };
}

async function main() {
	const { READ_TOKEN, WRITE_TOKEN, SECURITY_TOKEN, ORG, HOME, CRAWL_RESULT, GITHUB_STEP_SUMMARY, GITHUB_SERVER_URL = 'https://github.com', GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
	const { existsSync } = await import( 'node:fs' );
	const r = await run( {
		crawl: CRAWL_RESULT && existsSync( CRAWL_RESULT ) ? JSON.parse( readFileSync( CRAWL_RESULT, 'utf8' ) ) : null,
		read: makeApi( READ_TOKEN ),
		sec: SECURITY_TOKEN ? makeApi( SECURITY_TOKEN ) : null,
		write: makeApi( WRITE_TOKEN || READ_TOKEN ),
		org: ORG,
		home: HOME,
		runUrl: `${ GITHUB_SERVER_URL }/${ GITHUB_REPOSITORY }/actions/runs/${ GITHUB_RUN_ID }`,
	} );
	if ( GITHUB_STEP_SUMMARY ) {
		const { appendFileSync } = await import( 'node:fs' );
		appendFileSync( GITHUB_STEP_SUMMARY, r.summary + '\n' );
	}
	console.log( r.summary );
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	await main();
}
