// Persistent history of everything Fallrohr does in the background.
//
// Stored as one JSON object per line in `activity.jsonl` in the data dir, apart
// from db.json so that logging never rewrites the library database. A job is
// written when it starts and again when it ends; the last line for an id wins.
// A job that is still 'running' when the file is loaded was cut off by a
// restart or crash and is marked 'interrupted'.

import { randomUUID } from 'crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DOWNLOAD_DIR } from '$lib/db';
import { emit } from '$lib/server/events';
import type { ActivityEntry, ActivityPage, ActivitySummary, ActivityType } from '$lib/job-types';

const LOG_PATH = join(DOWNLOAD_DIR, 'activity.jsonl');
const MAX_ENTRIES = 5000;
const ONE_DAY = 24 * 60 * 60 * 1000;

let entries: Map<string, ActivityEntry> | null = null;
let lineCount = 0;

function serialize(list: Iterable<ActivityEntry>): string {
	let out = '';
	for (const e of list) out += JSON.stringify(e) + '\n';
	return out;
}

/** Rewrite the file with one line per entry, dropping the oldest beyond the limit. */
function compact(map: Map<string, ActivityEntry>) {
	for (const [id, e] of map) {
		if (map.size <= MAX_ENTRIES) break;
		if (e.status !== 'running') map.delete(id);
	}
	try {
		mkdirSync(DOWNLOAD_DIR, { recursive: true });
		writeFileSync(LOG_PATH + '.tmp', serialize(map.values()));
		renameSync(LOG_PATH + '.tmp', LOG_PATH);
	} catch (e) {
		console.error('[activity] could not rewrite the history file:', e);
	}
	lineCount = map.size;
}

function load(): Map<string, ActivityEntry> {
	if (entries) return entries;
	const map = new Map<string, ActivityEntry>();
	let raw = '';
	try {
		raw = readFileSync(LOG_PATH, 'utf8');
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
			// Keep the unreadable file as it is and log to memory only
			console.error('[activity] could not read the history file:', e);
			return (entries = map);
		}
	}
	for (const line of raw.split('\n')) {
		if (!line) continue;
		try {
			const e = JSON.parse(line) as ActivityEntry;
			if (e.id) map.set(e.id, e);
		} catch {
			// half-written line from a crash
		}
	}
	const now = new Date().toISOString();
	for (const e of map.values()) {
		if (e.status !== 'running') continue;
		e.status = 'interrupted';
		e.endedAt = now;
		e.summary =
			e.type === 'conversion'
				? 'Fallrohr restarted. The conversion starts over from the beginning.'
				: 'Fallrohr stopped before this finished.';
	}
	entries = map;
	compact(map);
	return map;
}

function persist(entry: ActivityEntry) {
	const map = load();
	map.set(entry.id, entry);
	try {
		appendFileSync(LOG_PATH, serialize([entry]));
		lineCount++;
	} catch (e) {
		// Losing a history line must never break the job itself
		console.error('[activity] could not write to the history file:', e);
	}
	if (lineCount > MAX_ENTRIES * 2 || map.size > MAX_ENTRIES + 500) compact(map);
}

/** Note the start of a job. Pass the id to finishActivity when it ends. */
export function startActivity(
	entry: Pick<ActivityEntry, 'type' | 'title'> & Partial<ActivityEntry>
) {
	const full: ActivityEntry = {
		...entry,
		id: randomUUID(),
		status: 'running',
		at: new Date().toISOString()
	};
	persist(full);
	return full.id;
}

export function finishActivity(
	id: string,
	patch: Partial<ActivityEntry> & Pick<ActivityEntry, 'status'>
) {
	const existing = load().get(id);
	if (!existing) return;
	persist({ ...existing, ...patch, endedAt: new Date().toISOString() });
	emit('activity', { id });
}

/** Record something that has already happened. */
export function recordActivity(
	entry: Pick<ActivityEntry, 'type' | 'title' | 'status'> & Partial<ActivityEntry>
) {
	const now = new Date().toISOString();
	const id = randomUUID();
	persist({ at: now, endedAt: now, ...entry, id });
	emit('activity', { id });
}

function summarize(list: ActivityEntry[]): ActivitySummary {
	const since = new Date(Date.now() - ONE_DAY).toISOString();
	const s: ActivitySummary = {
		downloaded: 0,
		converted: 0,
		removed: 0,
		failed: 0,
		diskDelta: 0
	};
	for (const e of list) {
		if ((e.endedAt ?? e.at) < since) continue;
		s.diskDelta += e.diskDelta ?? 0;
		if (e.status === 'failed') s.failed++;
		if (e.status !== 'done' || e.routine) continue;
		if (e.type === 'download') s.downloaded++;
		else if (e.type === 'conversion') s.converted++;
		else if (e.type === 'cleanup') s.removed++;
	}
	return s;
}

export function getActivity(opts: {
	type?: ActivityType;
	routine?: boolean;
	/** Id of the last entry of the previous page */
	before?: string;
	limit?: number;
}): ActivityPage {
	const finished = [...load().values()]
		.filter((e) => e.status !== 'running')
		.reverse()
		.sort((a, b) => (b.endedAt ?? b.at).localeCompare(a.endedAt ?? a.at));
	const matching = finished.filter(
		(e) => (!opts.type || e.type === opts.type) && (opts.routine || !e.routine)
	);
	const start = opts.before ? matching.findIndex((e) => e.id === opts.before) + 1 : 0;
	const limit = opts.limit ?? 50;
	return {
		entries: matching.slice(start, start + limit),
		hasMore: matching.length > start + limit,
		summary: summarize(finished)
	};
}

/** Called once on server start, before any job can run. */
export function initActivity(version: string) {
	const before = load();
	const interrupted = [...before.values()].filter(
		(e) => e.status === 'interrupted' && Date.now() - Date.parse(e.endedAt ?? '') < 5000
	).length;
	recordActivity({
		type: 'system',
		status: 'done',
		title: `Fallrohr ${version} started`,
		summary:
			interrupted > 0
				? `${interrupted} unfinished ${interrupted === 1 ? 'job was' : 'jobs were'} interrupted.`
				: undefined
	});
}
