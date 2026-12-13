// Effort (effort.yml; factory#385): what each developer run cost, rolled up
// weekly, and the what-broke log. A plain script, no AI.
//
// The numbers come from the run report every developer run leaves on its PR
// or issue (`<!-- agent-run {...} -->`, factory's agent-report.mjs), joined to
// the workflow run by its URL, plus the run's length from the Actions API.
//
// One effort unit is $1 of tokens at list price, as Claude Code reports for
// the run. It is a relative measure ("this took 5x that"): the plan isn't
// billed this way. The raw values are always beside it.
//
// Daily: rows for runs that failed, were reworked, ended without a PR or
// waited a long time are appended to the table in the log issue's body
// (ops/effort.rules.json `log`). A row is never changed once it is there, so
// the Why and Fix columns are a person's to fill in. Mondays (or ROLLUP=true):
// the week's rollup is posted on the same issue as a comment, one per week.
//
// join(), broke(), appendRows() and rollup() are pure; gather() takes an
// `api` function, so the tests feed it recorded shapes. main() wires tokens.
//
// Env: READ_TOKEN (the agent app's: reads every repo), WRITE_TOKEN (issues
// write on the log's repo; none = a dry run that prints), ROLLUP (true =
// post the rollup today), DAYS (the rollup's window, default 7),
// GITHUB_STEP_SUMMARY.

import { readFileSync } from 'node:fs';

export const RULES = JSON.parse( readFileSync( new URL( './effort.rules.json', import.meta.url ), 'utf8' ) );
const BAD = new Set( [ 'failure', 'timed_out', 'startup_failure', 'cancelled' ] );
const DAY = 864e5;
const round = ( value, places = 1 ) => Math.round( value * 10 ** places ) / 10 ** places;
const short = ( repo ) => repo.split( '/' )[ 1 ].replace( /^performant-/, '' );
const sum = ( list, pick ) => list.reduce( ( total, x ) => total + ( pick( x ) ?? 0 ), 0 );

export function median( values ) {
	const v = values.filter( ( x ) => x !== null && x !== undefined ).sort( ( a, b ) => a - b );
	if ( ! v.length ) {
		return null;
	}
	return v.length % 2 ? v[ ( v.length - 1 ) / 2 ] : ( v[ v.length / 2 - 1 ] + v[ v.length / 2 ] ) / 2;
}

// A run report comment → { run, on, number, at, ...the report's JSON }, or
// null when the comment isn't one. `run` is the Actions run id in its
// "Run:" line; `on` and `number` say where it was posted (a PR, or the issue
// when the run opened no PR).
export function parseReport( comment ) {
	const json = /<!-- agent-run (\{.*\}) -->/.exec( comment.body ?? '' );
	if ( ! json ) {
		return null;
	}
	let data;
	try {
		data = JSON.parse( json[ 1 ] );
	} catch {
		return null;
	}
	const run = /Run: https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/actions\/runs\/(\d+)/.exec( comment.body );
	const where = /\/(pull|issues)\/(\d+)#/.exec( comment.html_url ?? '' );
	return { ...data, run: run ? Number( run[ 2 ] ) : null, runRepo: run?.[ 1 ] ?? null, on: where?.[ 1 ] ?? null, number: where ? Number( where[ 2 ] ) : null, at: comment.created_at };
}

// One entry per developer run of one repo: the run, its report if it left
// one, and its issue's PR. kind: worked (the model ran), idle (nothing to
// do), failed (it stopped before a report).
export function join( { repo, runs, reports, pulls, jobs = {} } ) {
	const byRun = new Map( reports.filter( ( r ) => r.run && r.runRepo === repo ).map( ( r ) => [ r.run, r ] ) );
	return runs.map( ( run ) => {
		const report = byRun.get( run.id ) ?? null;
		const issue = report?.issue ?? null;
		const pr = issue ? pulls.find( ( p ) => p.head?.ref?.startsWith( `agent/${ issue }-` ) ) ?? null : null;
		const failedStep = ( jobs[ run.id ] ?? [] ).flatMap( ( j ) => ( j.steps ?? [] ).filter( ( s ) => BAD.has( s.conclusion ) ).map( ( s ) => `${ j.name.replace( / \(.*/, '' ) }: ${ s.name }` ) )[ 0 ] ?? null;
		return {
			repo,
			id: run.id,
			url: run.html_url,
			at: run.created_at,
			conclusion: run.conclusion,
			jobMinutes: run.run_started_at && run.updated_at ? round( ( new Date( run.updated_at ) - new Date( run.run_started_at ) ) / 6e4 ) : null,
			kind: report ? 'worked' : BAD.has( run.conclusion ) ? 'failed' : 'idle',
			failedStep,
			report,
			issue,
			units: report?.cost_usd ?? null,
			pr: pr ? { number: pr.number, merged: Boolean( pr.merged_at ), state: pr.state } : null,
		};
	} );
}

// What the script can see went wrong: [{ key, at, url, issue, what, why }].
// `key` is the run id the row is known by (the first run of a group).
export function broke( entries, rules = RULES ) {
	const rows = [];
	const add = ( e, what, why = '' ) => rows.push( { key: e.id, at: e.at, url: e.url, issue: e.issue ? `${ short( e.repo ) }#${ e.issue }` : short( e.repo ), what, why } );
	const noPr = new Map();
	for ( const e of [ ...entries ].sort( ( a, b ) => new Date( a.at ) - new Date( b.at ) ) ) {
		const r = e.report;
		if ( BAD.has( e.conclusion ) ) {
			add( e, `The run ended as \`${ e.conclusion }\`${ r ? ` after ${ r.turns } turns` : ' before the model reported' }.`, e.failedStep ? `Step: ${ e.failedStep }.` : '' );
		}
		if ( ! r ) {
			continue;
		}
		if ( r.outcome !== 'success' ) {
			add( e, `The agent ended with \`${ r.outcome }\` after ${ r.turns } turns (${ e.units ?? '?' } units).` );
		}
		if ( r.mode === 'resume' ) {
			add( e, `Reworked: a follow-up run${ e.pr ? ` on PR #${ e.pr.number }` : '' } (${ e.units ?? '?' } units).`, 'Its checks were red or it could not merge.' );
		}
		if ( r.parts !== undefined && e.jobMinutes !== null && r.minutes !== null && e.jobMinutes - r.minutes >= rules.waitMinutes ) {
			add( e, `The job ran ${ e.jobMinutes } min; the agent worked ${ r.minutes }. The other ${ round( e.jobMinutes - r.minutes ) } min were waiting${ r.parts > 1 ? ` (a background task woke it ${ r.parts - 1 } time${ r.parts > 2 ? 's' : '' })` : '' }.` );
		}
		if ( r.mode !== 'resume' && r.on === 'issues' && r.outcome === 'success' ) {
			const k = `${ e.repo }#${ e.issue }`;
			noPr.set( k, [ ...( noPr.get( k ) ?? [] ), e ] );
		}
	}
	for ( const group of noPr.values() ) {
		const [ first ] = group;
		const units = round( sum( group, ( e ) => e.units ), 2 );
		add( first, group.length >= rules.repeatPicks
			? `Picked ${ group.length } times up to ${ group.at( -1 ).at.slice( 5, 16 ).replace( 'T', ' ' ) } UTC; each run stopped without a PR (${ units } units in all).`
			: `${ group.length === 1 ? 'A run' : `${ group.length } runs` } ended without a PR (${ units } units).` );
	}
	return rows.sort( ( a, b ) => new Date( a.at ) - new Date( b.at ) );
}

export const LOG_MARK = '<!-- what-broke -->';
const LOG_HEAD = [ '| Date | Run | Issue | What happened | Why | Fix or rule |', '| --- | --- | --- | --- | --- | --- |' ];
// A table cell: a backslash and a pipe are escaped (the backslash first), a line break is a space.
const cell = ( text ) => String( text ).replace( /\\/g, '\\\\' ).replace( /\|/g, '\\|' ).replace( /\r?\n/g, ' ' );
export const logRow = ( r ) => `| ${ r.at.slice( 5, 10 ) } | [${ r.key }](${ r.url }) | ${ r.issue } | ${ cell( r.what ) } | ${ cell( r.why ) } | |`;

// The log body with the new rows after the table's last row. A run already
// in the body (its id in a run link) gets no second row, and nothing that is
// there is changed. → { body, added }.
export function appendRows( body, rows ) {
	const have = new Set( [ ...( body ?? '' ).matchAll( /actions\/runs\/(\d+)/g ) ].map( ( m ) => Number( m[ 1 ] ) ) );
	const fresh = rows.filter( ( r ) => ! have.has( r.key ) );
	if ( ! fresh.length ) {
		return { body: body ?? '', added: 0 };
	}
	const lines = ( body ?? '' ).split( '\n' );
	let last = lines.findLastIndex( ( l ) => l.trimStart().startsWith( '|' ) );
	if ( last === -1 ) {
		lines.push( '', ...LOG_HEAD );
		last = lines.length - 1;
	}
	lines.splice( last + 1, 0, ...fresh.map( logRow ) );
	return { body: lines.join( '\n' ), added: fresh.length };
}

// What a heavy run's report says about the kind of work it was.
export function signals( e, rules = RULES ) {
	const r = e.report;
	const out = [];
	if ( r.mode === 'resume' ) {
		out.push( 'follow-up' );
	}
	if ( r.outcome !== 'success' ) {
		out.push( r.outcome );
	} else if ( r.turns >= rules.turnLimit ) {
		out.push( 'at the turn limit' );
	}
	if ( r.parts === undefined ) {
		out.push( 'old report (last part only)' );
		return out;
	}
	if ( e.jobMinutes !== null && r.minutes !== null && e.jobMinutes - r.minutes >= rules.waitMinutes ) {
		out.push( `waited ${ round( e.jobMinutes - r.minutes ) } min` );
	}
	if ( ( r.model_minutes ?? null ) !== null && r.minutes - r.model_minutes >= rules.toolMinutes ) {
		out.push( `tools ran ${ round( r.minutes - r.model_minutes ) } of its ${ r.minutes } min` );
	}
	const checks = sum( Object.entries( r.tool_calls ?? {} ).filter( ( [ name ] ) => /check/i.test( name ) ), ( [ , count ] ) => count );
	if ( checks >= rules.manyChecks ) {
		out.push( `${ checks } check runs` );
	}
	if ( r.tool_errors >= rules.manyErrors ) {
		out.push( `${ r.tool_errors } failed tool calls` );
	}
	if ( r.rereads >= rules.manyRereads ) {
		out.push( `${ r.rereads } repeat reads` );
	}
	return out;
}

const pct = ( part, whole ) => ( whole ? `${ Math.round( ( 100 * part ) / whole ) }%` : 'n/a' );
const times = ( value, base ) => ( base ? `${ round( value / base ) }×` : '' );
const num = ( value, places = 2 ) => ( value === null ? '?' : round( value, places ).toLocaleString( 'en-US' ) );

// The week's rollup, as markdown. `entries` are every repo's, in the window.
export function rollup( entries, { from, to, logUrl = '', rules = RULES } = {} ) {
	const worked = entries.filter( ( e ) => e.kind === 'worked' );
	const priced = worked.filter( ( e ) => e.units !== null ).sort( ( a, b ) => b.units - a.units );
	const total = sum( priced, ( e ) => e.units );
	const mid = median( priced.map( ( e ) => e.units ) );
	const heavy = priced.slice( 0, Math.ceil( priced.length * rules.heavyShare ) );
	const over = priced.filter( ( e ) => mid && e.units > rules.heavyTimes * mid );

	// By issue, then by repo.
	const issues = new Map();
	for ( const e of worked ) {
		const k = `${ e.repo }#${ e.issue }`;
		const g = issues.get( k ) ?? { repo: e.repo, issue: e.issue, runs: [], pr: null };
		g.runs.push( e );
		g.pr = e.pr ?? g.pr;
		issues.set( k, g );
	}
	const byIssue = [ ...issues.values() ].map( ( g ) => ( { ...g, units: sum( g.runs, ( e ) => e.units ) } ) ).sort( ( a, b ) => b.units - a.units );
	const midIssue = median( byIssue.map( ( g ) => g.units ) );
	const merged = byIssue.filter( ( g ) => g.pr?.merged );
	const repos = [ ...new Set( entries.map( ( e ) => e.repo ) ) ].sort();

	const L = [
		`## Effort: ${ from.slice( 0, 10 ) } to ${ to.slice( 0, 10 ) } (UTC)`,
		'',
		'**1 effort unit = $1 of tokens at list price**, as Claude Code reports for the run. It is a relative measure: the plan is not billed this way. Minutes are beside it: the agent\'s (the model and the tools it ran) and the job\'s (with any waiting).',
		'',
		'| | |',
		'| --- | --- |',
		`| Developer runs | ${ entries.length }: ${ worked.length } started the model, ${ entries.filter( ( e ) => e.kind === 'idle' ).length } found nothing to do, ${ entries.filter( ( e ) => e.kind === 'failed' ).length } stopped before a report |`,
		`| Effort | ${ num( total ) } units; ${ num( sum( worked, ( e ) => e.report.minutes ), 0 ) } agent min; ${ num( sum( entries, ( e ) => e.jobMinutes ), 0 ) } job min |`,
		`| Per merged PR | ${ merged.length ? `${ num( total / merged.length ) } units (all effort ÷ ${ merged.length } merged PRs)` : 'no PR from these runs has merged' } |`,
		`| Median run | ${ num( mid ) } units; median issue ${ num( midIssue ) } units |`,
		`| The heavy ${ Math.round( rules.heavyShare * 100 ) }% | ${ heavy.length } runs used ${ pct( sum( heavy, ( e ) => e.units ), total ) } of the effort |`,
		`| Above ${ rules.heavyTimes }× the median | ${ over.length } runs, ${ pct( sum( over, ( e ) => e.units ), total ) } of the effort |`,
		...( worked.length > priced.length ? [ `| Without a cost | ${ worked.length - priced.length } runs did not finish, so they have no cost and are in no total |` ] : [] ),
		'',
		'### By repo',
		'',
		'| Repo | Runs that worked | Idle | Failed | Units | Agent min | Job min | Issues | Merged PRs | Units per merged PR |',
		'| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
	];
	for ( const repo of repos ) {
		const all = entries.filter( ( e ) => e.repo === repo );
		const w = all.filter( ( e ) => e.kind === 'worked' );
		const units = sum( w, ( e ) => e.units );
		const m = merged.filter( ( g ) => g.repo === repo ).length;
		L.push( `| ${ short( repo ) } | ${ w.length } | ${ all.filter( ( e ) => e.kind === 'idle' ).length } | ${ all.filter( ( e ) => e.kind === 'failed' ).length } | ${ num( units ) } | ${ num( sum( w, ( e ) => e.report.minutes ), 0 ) } | ${ num( sum( all, ( e ) => e.jobMinutes ), 0 ) } | ${ byIssue.filter( ( g ) => g.repo === repo ).length } | ${ m } | ${ m ? num( units / m ) : 'n/a' } |` );
	}
	L.push( '', `### By issue (the ${ Math.min( rules.issueRows, byIssue.length ) } largest of ${ byIssue.length })`, '', '| Issue | Runs | Units | × median issue | Turns | Agent min | Job min | PR |', '| --- | --- | --- | --- | --- | --- | --- | --- |' );
	for ( const g of byIssue.slice( 0, rules.issueRows ) ) {
		const pr = g.pr ? `#${ g.pr.number } ${ g.pr.merged ? 'merged' : g.pr.state }` : 'none';
		L.push( `| ${ short( g.repo ) }#${ g.issue } | ${ g.runs.length } | ${ num( g.units ) } | ${ times( g.units, midIssue ) } | ${ sum( g.runs, ( e ) => e.report.turns ) } | ${ num( sum( g.runs, ( e ) => e.report.minutes ), 1 ) } | ${ num( sum( g.runs, ( e ) => e.jobMinutes ), 0 ) } | ${ pr } |` );
	}
	L.push( '', `### The heavy ${ Math.round( rules.heavyShare * 100 ) }% of runs`, '', '| Run | Issue | Units | × median run | Turns | Agent min | Job min | What the report says |', '| --- | --- | --- | --- | --- | --- | --- | --- |' );
	for ( const e of heavy ) {
		L.push( `| [${ e.id }](${ e.url }) | ${ short( e.repo ) }#${ e.issue } | ${ num( e.units ) } | ${ times( e.units, mid ) } | ${ e.report.turns } | ${ num( e.report.minutes, 1 ) } | ${ num( e.jobMinutes, 0 ) } | ${ signals( e, rules ).join( '; ' ) || 'nothing unusual' } |` );
	}
	L.push( '', logUrl ? `What broke, one row per run: ${ logUrl }` : '', '', `<!-- effort-rollup to=${ to.slice( 0, 10 ) } -->` );
	return L.join( '\n' );
}

export function makeApi( token ) {
	return async function api( path, { method = 'GET', body, paginate = false } = {} ) {
		const out = [];
		let url = path.startsWith( 'http' ) ? path : `https://api.github.com/${ path }`;
		for ( ;; ) {
			const res = await fetch( url, { method, headers: { Authorization: `Bearer ${ token }`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, body: body ? JSON.stringify( body ) : undefined } );
			if ( ! res.ok ) {
				throw new Error( `${ method } ${ path }: ${ res.status } ${ ( await res.text() ).slice( 0, 200 ) }` );
			}
			const json = await res.json();
			if ( ! paginate ) {
				return json;
			}
			out.push( ...( Array.isArray( json ) ? json : json.workflow_runs ?? json.jobs ?? [] ) );
			const next = /<([^>]+)>; rel="next"/.exec( res.headers.get( 'link' ) ?? '' );
			if ( ! next ) {
				return out;
			}
			url = next[ 1 ];
		}
	};
}

// One repo's runs, reports and PRs since `from`. Jobs are read only for the
// runs that stopped badly (to name the step).
export async function gather( { api, repo, from, rules = RULES } ) {
	const since = from.slice( 0, 19 ) + 'Z';
	const runs = ( await api( `repos/${ repo }/actions/workflows/${ rules.workflow }/runs?created=${ encodeURIComponent( '>=' + since ) }&per_page=100`, { paginate: true } ) ).filter( ( r ) => r.status === 'completed' );
	const comments = await api( `repos/${ repo }/issues/comments?since=${ since }&per_page=100`, { paginate: true } );
	const pulls = await api( `repos/${ repo }/pulls?state=all&sort=updated&direction=desc&per_page=100` );
	const jobs = {};
	for ( const r of runs.filter( ( x ) => BAD.has( x.conclusion ) ) ) {
		jobs[ r.id ] = await api( `repos/${ repo }/actions/runs/${ r.id }/jobs?per_page=100`, { paginate: true } );
	}
	return { repo, runs, reports: comments.map( parseReport ).filter( Boolean ), pulls, jobs };
}

export async function run( { read, write = null, now = Date.now(), days = 7, postRollup = false, rules = RULES } ) {
	const to = new Date( now ).toISOString();
	const from = new Date( now - Math.max( days, rules.logDays ) * DAY ).toISOString();
	const entries = [];
	const errors = [];
	for ( const repo of rules.repos ) {
		try {
			entries.push( ...join( await gather( { api: read, repo, from, rules } ) ) );
		} catch ( e ) {
			errors.push( `${ repo }: ${ e.message }` );
		}
	}
	const [ logRepo, logNumber ] = rules.log.split( '#' );
	const logUrl = `https://github.com/${ logRepo }/issues/${ logNumber }`;
	const summary = [];

	// The log: the last logDays days' rows, appended.
	const recent = entries.filter( ( e ) => new Date( e.at ) >= now - rules.logDays * DAY );
	const rows = broke( recent, rules );
	const issue = await read( `repos/${ logRepo }/issues/${ logNumber }` );
	const next = appendRows( issue.body, rows );
	if ( next.added && write ) {
		await write( `repos/${ logRepo }/issues/${ logNumber }`, { method: 'PATCH', body: { body: next.body } } );
	}
	summary.push( `What broke: ${ rows.length } rows from the last ${ rules.logDays } days, ${ next.added } new${ write ? '' : ' (dry run: not written)' }. ${ logUrl }` );

	let text = null;
	if ( postRollup ) {
		const fromRollup = new Date( now - days * DAY ).toISOString();
		text = rollup( entries.filter( ( e ) => new Date( e.at ) >= new Date( fromRollup ) ), { from: fromRollup, to, logUrl, rules } );
		if ( errors.length ) {
			text += `\n\n**Could not read:** ${ errors.join( '; ' ) }`;
		}
		if ( write ) {
			const mark = `<!-- effort-rollup to=${ to.slice( 0, 10 ) } -->`;
			const mine = ( await read( `repos/${ logRepo }/issues/${ logNumber }/comments?per_page=100`, { paginate: true } ) ).find( ( c ) => c.body?.includes( mark ) );
			const posted = mine
				? await write( `repos/${ logRepo }/issues/comments/${ mine.id }`, { method: 'PATCH', body: { body: text } } )
				: await write( `repos/${ logRepo }/issues/${ logNumber }/comments`, { method: 'POST', body: { body: text } } );
			summary.push( `Rollup ${ mine ? 'updated' : 'posted' }: ${ posted.html_url }` );
		} else {
			summary.push( 'Rollup (dry run: not posted):', '', text );
		}
	}
	if ( errors.length ) {
		summary.push( `Could not read: ${ errors.join( '; ' ) }` );
	}
	return { entries, rows, added: next.added, body: next.body, rollup: text, summary: summary.join( '\n' ), errors };
}

async function main() {
	const { READ_TOKEN, WRITE_TOKEN, ROLLUP, DAYS, GITHUB_STEP_SUMMARY } = process.env;
	const now = Date.now();
	// The Monday scorecard's rollup: Mondays (UTC), or when asked.
	const postRollup = ROLLUP === 'true' || ( ROLLUP !== 'false' && new Date( now ).getUTCDay() === 1 );
	const r = await run( { read: makeApi( READ_TOKEN ), write: WRITE_TOKEN ? makeApi( WRITE_TOKEN ) : null, now, days: Number( DAYS ) || 7, postRollup } );
	if ( GITHUB_STEP_SUMMARY ) {
		const { appendFileSync } = await import( 'node:fs' );
		appendFileSync( GITHUB_STEP_SUMMARY, r.summary + '\n' );
	}
	console.log( r.summary );
	if ( r.errors.length === RULES.repos.length ) {
		process.exitCode = 1;
	}
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	await main();
}
