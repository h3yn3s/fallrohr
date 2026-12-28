import { XMLParser } from 'fast-xml-parser';
import { getDb, type FeedItem } from '$lib/db';
import type { Channel } from '$lib/channel-types';

const parser = new XMLParser({ ignoreAttributes: false });

// Per-feed cache with 5 minute TTL
const feedCache = new Map<string, { items: FeedItem[]; error?: string; fetchedAt: number }>();
const CACHE_TTL = 5 * 60 * 1000;

type FeedErrorHandler = (channel: Channel, error: string) => void;

/** Returns an empty list when the feed can't be fetched and reports why to onError. */
async function fetchFeed(channel: Channel, onError?: FeedErrorHandler): Promise<FeedItem[]> {
	if (!channel.feedUrl) return [];
	try {
		const res = await fetch(channel.feedUrl, { signal: AbortSignal.timeout(20000) });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const xml = await res.text();
		const data = parser.parse(xml);

		const entries = data?.feed?.entry;
		if (!entries) return [];

		const items = Array.isArray(entries) ? entries : [entries];
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return items.map((entry: Record<string, any>) => {
			const videoId = entry['yt:videoId'] ?? '';
			return {
				videoId,
				title: entry.title ?? '',
				channelName: channel.channelName,
				channelId: channel.channelId,
				published: entry.published ?? '',
				thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
				url: entry.link?.['@_href'] ?? `https://www.youtube.com/watch?v=${videoId}`
			};
		});
	} catch (e) {
		onError?.(channel, e instanceof Error ? e.message : String(e));
		return [];
	}
}

/** Make the next fetch of this channel ask YouTube again. */
export function forgetFeed(channelId: string) {
	feedCache.delete(channelId);
}

export async function fetchFeedCached(
	channel: Channel,
	onError?: FeedErrorHandler
): Promise<FeedItem[]> {
	const cached = feedCache.get(channel.channelId);
	if (cached && Date.now() - cached.fetchedAt < CACHE_TTL) {
		if (cached.error) onError?.(channel, cached.error);
		return cached.items;
	}

	let error: string | undefined;
	const items = await fetchFeed(channel, (_s, e) => (error = e));
	channel.lastCheckedAt = new Date().toISOString();
	channel.lastError = error;
	feedCache.set(channel.channelId, { items, error, fetchedAt: Date.now() });
	if (error) onError?.(channel, error);
	return items;
}

/** Fetch all feeds, merge into DB, return full persisted list. */
export async function fetchAllFeeds(
	channels: Channel[],
	onError?: FeedErrorHandler
): Promise<FeedItem[]> {
	const freshItems: FeedItem[] = [];
	for (const channel of channels) {
		const feedItems = await fetchFeedCached(channel, onError);
		freshItems.push(...feedItems);
	}

	// Merge into DB
	const db = await getDb();
	const existing = new Set(db.data.feedItems.map((f) => f.videoId));
	for (const item of freshItems) {
		if (!existing.has(item.videoId)) {
			db.data.feedItems.push(item);
			existing.add(item.videoId);
		}
	}
	// Also saves the result of the check on each channel
	await db.write();

	// Return all persisted items sorted newest-first
	const all = [...db.data.feedItems].sort(
		(a, b) => new Date(b.published).getTime() - new Date(a.published).getTime()
	);

	return all;
}
