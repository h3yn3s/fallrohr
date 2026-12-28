import { getDb } from '$lib/db';
import { fetchFeedCached, fetchAllFeeds } from '$lib/server/feeds';
import { enqueue } from '$lib/server/downloads';
import { runCleanup } from '$lib/server/cleanup';
import { recordActivity } from '$lib/server/activity';
import { emit } from '$lib/server/events';
import { getYoutubeBlock } from '$lib/server/youtube';
import type { Channel } from '$lib/channel-types';
import type { FeedCheckStatus } from '$lib/job-types';

const INTERVAL_MS = 60 * 60 * 1000; // 1 hour
let timer: ReturnType<typeof setInterval> | null = null;
let activeCheck: Promise<void> | null = null;
let lastRunAt: string | null = null;
let nextRunAt: string | null = null;

export function getFeedCheckStatus(): FeedCheckStatus {
	return { running: activeCheck !== null, lastRunAt, nextRunAt };
}

/** Check all channels. Joins the running check if there is one. */
export function checkFeeds(trigger: 'cron' | 'manual' = 'cron'): Promise<void> {
	activeCheck ??= runCheck(trigger).finally(() => {
		activeCheck = null;
		emit('feeds', getFeedCheckStatus());
	});
	emit('feeds', getFeedCheckStatus());
	return activeCheck;
}

function scheduledCheck() {
	if (getYoutubeBlock()) {
		console.log('[cron] channel check skipped, YouTube is on hold');
		return;
	}
	void checkFeeds('cron');
}

async function runCheck(trigger: 'cron' | 'manual') {
	const db = await getDb();
	const startedAt = new Date().toISOString();
	const queued: { channelName: string; count: number }[] = [];
	let stopError: string | undefined;
	const failedFeeds = new Map<string, string>();
	const onFeedError = (sub: { channelName: string }, error: string) =>
		failedFeeds.set(sub.channelName, error);
	const subs = db.data.channels.filter((c) => c.subscribedAt);
	const subCount = subs.length;
	let autoSubs: Channel[] = [];

	try {
		// Persist feed items for all subscriptions so channel pages can show them
		await fetchAllFeeds(subs, onFeedError);

		// Read after fetching, so that a channel changed in the meantime is respected
		autoSubs = db.data.channels.filter((c) => c.subscribedAt && c.autoDownload);
		if (autoSubs.length > 0) {
			const knownIds = new Set(db.data.videos.map((v) => v.id));

			for (const sub of autoSubs) {
				const items = await fetchFeedCached(sub, onFeedError);
				const keepUnwatched = sub.keepUnwatched ?? db.data.settings.keepUnwatched;
				const subscribedAt = new Date(sub.subscribedAt ?? sub.addedAt).getTime();

				const newItems = items
					.filter((item) => {
						if (knownIds.has(item.videoId)) return false;
						const pubTime = new Date(item.published).getTime();
						return pubTime > subscribedAt;
					})
					.slice(0, keepUnwatched);

				for (const item of newItems) {
					enqueue(item.url, item.videoId, undefined, `Auto-download: ${sub.channelName}`);
				}
				if (newItems.length > 0) {
					queued.push({ channelName: sub.channelName, count: newItems.length });
				}
			}

			await runCleanup('Channel check');
		}
	} catch (e) {
		stopError = e instanceof Error ? e.message : String(e);
	}

	lastRunAt = new Date().toISOString();
	const totalQueued = queued.reduce((sum, q) => sum + q.count, 0);
	const summary = [
		`${subCount} ${subCount === 1 ? 'channel' : 'channels'} checked, ${autoSubs.length} with auto-download.`,
		totalQueued > 0
			? `${totalQueued} new ${totalQueued === 1 ? 'video' : 'videos'} queued.`
			: 'Nothing new to download.'
	];
	if (failedFeeds.size > 0) summary.push(`${failedFeeds.size} could not be reached.`);
	const allFailed = subCount > 0 && failedFeeds.size === subCount;
	recordActivity({
		type: 'feeds',
		status: stopError || allFailed ? 'failed' : 'done',
		title: 'Channel check',
		at: startedAt,
		source: trigger === 'manual' ? 'You' : 'Hourly schedule',
		summary: stopError ? `Stopped with an error: ${stopError}` : summary.join(' '),
		facts: [
			...queued.map((q): [string, string] => [q.channelName, `${q.count} queued`]),
			...[...failedFeeds].map(([name, error]): [string, string] => [name, `Failed: ${error}`])
		],
		routine: !stopError && totalQueued === 0 && failedFeeds.size === 0
	});
}

export function startCron() {
	if (timer) return;
	const firstInterval = new Date(Date.now() + INTERVAL_MS).toISOString();
	nextRunAt = new Date(Date.now() + 10000).toISOString();
	setTimeout(() => {
		nextRunAt = firstInterval;
		scheduledCheck();
	}, 10000).unref();
	timer = setInterval(() => {
		nextRunAt = new Date(Date.now() + INTERVAL_MS).toISOString();
		scheduledCheck();
	}, INTERVAL_MS);
	// Don't keep the process alive after the server has shut down
	timer.unref();
}
