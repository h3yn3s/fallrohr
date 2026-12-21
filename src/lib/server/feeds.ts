import { XMLParser } from 'fast-xml-parser';
import { getDb, type Subscription, type FeedItem } from '$lib/db';

const parser = new XMLParser({ ignoreAttributes: false });

// Per-feed cache with 5 minute TTL
const feedCache = new Map<string, { items: FeedItem[]; error?: string; fetchedAt: number }>();
const CACHE_TTL = 5 * 60 * 1000;

type FeedErrorHandler = (sub: Subscription, error: string) => void;

/** Returns an empty list when the feed can't be fetched and reports why to onError. */
async function fetchFeed(sub: Subscription, onError?: FeedErrorHandler): Promise<FeedItem[]> {
	try {
		const res = await fetch(sub.feedUrl);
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
				channelName: sub.channelName,
				channelId: sub.channelId,
				published: entry.published ?? '',
				thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
				url: entry.link?.['@_href'] ?? `https://www.youtube.com/watch?v=${videoId}`
			};
		});
	} catch (e) {
		onError?.(sub, e instanceof Error ? e.message : String(e));
		return [];
	}
}

export async function fetchFeedCached(
	sub: Subscription,
	onError?: FeedErrorHandler
): Promise<FeedItem[]> {
	const cached = feedCache.get(sub.channelId);
	if (cached && Date.now() - cached.fetchedAt < CACHE_TTL) {
		if (cached.error) onError?.(sub, cached.error);
		return cached.items;
	}

	let error: string | undefined;
	const items = await fetchFeed(sub, (_s, e) => (error = e));
	feedCache.set(sub.channelId, { items, error, fetchedAt: Date.now() });
	if (error) onError?.(sub, error);
	return items;
}

/** Fetch all feeds, merge into DB, return full persisted list. */
export async function fetchAllFeeds(
	subs: Subscription[],
	onError?: FeedErrorHandler
): Promise<FeedItem[]> {
	const freshItems: FeedItem[] = [];
	for (const sub of subs) {
		const feedItems = await fetchFeedCached(sub, onError);
		freshItems.push(...feedItems);
	}

	// Merge into DB
	const db = await getDb();
	const existing = new Set(db.data.feedItems.map((f) => f.videoId));
	let added = 0;
	for (const item of freshItems) {
		if (!existing.has(item.videoId)) {
			db.data.feedItems.push(item);
			existing.add(item.videoId);
			added++;
		}
	}
	if (added > 0) {
		await db.write();
	}

	// Return all persisted items sorted newest-first
	const all = [...db.data.feedItems].sort(
		(a, b) => new Date(b.published).getTime() - new Date(a.published).getTime()
	);

	return all;
}
