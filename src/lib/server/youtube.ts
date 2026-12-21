// Keeps Fallrohr within what YouTube tolerates: spaces out requests, and holds
// everything back for a while once YouTube answers with a rate limit or bot check.

import { getDb } from '$lib/db';
import { recordActivity } from '$lib/server/activity';
import { emit } from '$lib/server/events';
import { formatSeconds } from '$lib/format';
import type { YoutubeBlock } from '$lib/job-types';

const HOUR = 60 * 60 * 1000;
/** How long to hold back after the first, second, ... block in a row */
const COOLDOWNS = [3 * HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR];

// Pauses as in yt-dlp's own "-t sleep" preset
const PAUSE_MIN = 10_000;
const PAUSE_MAX = 20_000;
const REQUEST_ARGS = ['--sleep-requests', '0.75'];

const HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com'];

const BLOCK_PATTERN =
	/HTTP Error 429|Too Many Requests|confirm you.{1,8}re not a bot|rate-limited by YouTube|content isn.{1,8}t available, try again later/i;

/** The latest block. Kept after it ends, until a download proves that YouTube is fine again. */
let block: YoutubeBlock | null = null;
let holding = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let nextStartAt = 0;
const resumeListeners: (() => void)[] = [];

export function isYoutubeUrl(url: string): boolean {
	try {
		const { hostname } = new URL(url);
		return HOSTS.some((h) => hostname === h || hostname.endsWith('.' + h));
	} catch {
		return false;
	}
}

/** True for a link to one video that isn't opened as part of a playlist. */
export function isSingleYoutubeVideo(url: string): boolean {
	if (!isYoutubeUrl(url)) return false;
	const { hostname, pathname, searchParams } = new URL(url);
	if (searchParams.has('list')) return false;
	if (hostname === 'youtu.be') return pathname.length > 1;
	return (pathname === '/watch' && searchParams.has('v')) || /^\/shorts\/[^/]+/.test(pathname);
}

/** Extra yt-dlp arguments that space out the requests it makes for one URL. */
export function requestArgs(url: string): string[] {
	return isYoutubeUrl(url) ? REQUEST_ARGS : [];
}

/** The error in a failed yt-dlp run's output that shows YouTube is blocking us, if any. */
export function findBlock(lines: string[]): string | undefined {
	return lines.findLast((l) => l.startsWith('ERROR:') && BLOCK_PATTERN.test(l));
}

/** The running block, or null when YouTube may be contacted. */
export function getYoutubeBlock(): YoutubeBlock | null {
	return holding ? block : null;
}

/** Milliseconds until the next video may start. */
export function pauseLeft(): number {
	return Math.max(0, nextStartAt - Date.now());
}

/** Call when a YouTube job has ended, so that the next one waits a little. */
export function startPause() {
	nextStartAt = Date.now() + PAUSE_MIN + Math.random() * (PAUSE_MAX - PAUSE_MIN);
}

/** Run a callback whenever a block has ended. */
export function onYoutubeResume(listener: () => void) {
	resumeListeners.push(listener);
}

async function save() {
	try {
		const db = await getDb();
		db.data.youtubeBlock = block;
		await db.write();
	} catch (e) {
		console.error('[youtube] could not save the block state:', e);
	}
}

function hold(until: number) {
	holding = true;
	if (timer) clearTimeout(timer);
	timer = setTimeout(resumeYoutube, Math.max(0, until - Date.now()));
	timer.unref();
}

export function reportBlock(reason: string) {
	// A second command that was already running adds nothing new
	if (holding) return;
	const strikes = (block?.strikes ?? 0) + 1;
	const cooldown = COOLDOWNS[Math.min(strikes, COOLDOWNS.length) - 1];
	const now = Date.now();
	block = {
		since: new Date(now).toISOString(),
		until: new Date(now + cooldown).toISOString(),
		strikes,
		reason: reason.slice(0, 500)
	};
	hold(now + cooldown);
	console.warn(`[youtube] blocked (${strikes} in a row), on hold until ${block.until}: ${reason}`);
	recordActivity({
		type: 'system',
		status: 'failed',
		title: 'YouTube is blocking requests',
		summary: `YouTube downloads and scheduled channel checks are on hold for ${formatSeconds(cooldown / 1000)}.`,
		facts: [['Blocks in a row', String(strikes)]],
		log: [block.reason]
	});
	emit('youtube', block);
	void save();
}

/** End the hold, because the time is up or the user wants to try again. */
export function resumeYoutube() {
	if (!holding) return;
	holding = false;
	if (timer) clearTimeout(timer);
	timer = null;
	// Keep the count of blocks, but don't hold again after a restart
	if (block) block = { ...block, until: new Date().toISOString() };
	console.log('[youtube] hold ended');
	emit('youtube', null);
	void save();
	for (const listener of resumeListeners) listener();
}

/** Call after a successful download: the next block starts with the shortest hold again. */
export function reportSuccess() {
	if (!block || holding) return;
	block = null;
	void save();
}

/** Pick up a hold from before a restart. Called once on server start. */
export async function initYoutube() {
	const db = await getDb();
	block = db.data.youtubeBlock ?? null;
	if (!block) return;
	const until = Date.parse(block.until);
	if (until > Date.now()) hold(until);
}
