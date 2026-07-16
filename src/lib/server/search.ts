import { getDb } from '$lib/db';
import type { ChannelHit, VideoHit, SearchResults } from '$lib/search-types';

const MATCH_ORDER: Record<VideoHit['matchedIn'], number> = { title: 0, channel: 1, description: 2 };

export async function search(q: string): Promise<SearchResults> {
	const db = await getDb();
	const needle = q.toLowerCase();

	// Channels from subscriptions, videos and feed items (same sources as the channels page)
	const channelMap = new Map<string, ChannelHit>();
	function ensureChannel(id: string, name: string) {
		if (!id || !name || channelMap.has(id)) return;
		channelMap.set(id, {
			channelId: id,
			channelName: name,
			downloadedCount: 0,
			isSubscribed: db.data.subscriptions.some((s) => s.channelId === id)
		});
	}
	for (const sub of db.data.subscriptions) ensureChannel(sub.channelId, sub.channelName);
	for (const v of db.data.videos) ensureChannel(v.channelId, v.uploader);
	for (const fi of db.data.feedItems) ensureChannel(fi.channelId, fi.channelName);
	for (const v of db.data.videos) {
		if (v.local && v.channelId) {
			const ch = channelMap.get(v.channelId);
			if (ch) ch.downloadedCount++;
		}
	}
	const channels = [...channelMap.values()]
		.filter((c) => c.channelName.toLowerCase().includes(needle))
		.sort((a, b) => a.channelName.localeCompare(b.channelName));

	// Videos known to the database (downloaded now or in the past)
	const videos: VideoHit[] = [];
	for (const v of db.data.videos) {
		let matchedIn: VideoHit['matchedIn'] | null = null;
		if (v.title.toLowerCase().includes(needle)) matchedIn = 'title';
		else if ((v.uploader || '').toLowerCase().includes(needle)) matchedIn = 'channel';
		else if ((v.description || '').toLowerCase().includes(needle)) matchedIn = 'description';
		if (!matchedIn) continue;
		videos.push({
			id: v.id,
			title: v.title,
			uploader: v.uploader,
			duration: v.duration,
			upload_date: v.upload_date,
			watchPercent: v.duration > 0 ? (v.watch_progress / v.duration) * 100 : 0,
			downloaded: v.local,
			thumbnail: v.local ? `/api/media/${v.id}.jpg` : v.thumbnail,
			url: v.webpage_url,
			matchedIn
		});
	}

	// Feed items that were never downloaded
	const knownIds = new Set(db.data.videos.map((v) => v.id));
	for (const fi of db.data.feedItems) {
		if (knownIds.has(fi.videoId)) continue;
		let matchedIn: VideoHit['matchedIn'] | null = null;
		if (fi.title.toLowerCase().includes(needle)) matchedIn = 'title';
		else if (fi.channelName.toLowerCase().includes(needle)) matchedIn = 'channel';
		if (!matchedIn) continue;
		videos.push({
			id: fi.videoId,
			title: fi.title,
			uploader: fi.channelName,
			duration: 0,
			upload_date: fi.published.slice(0, 10).replace(/-/g, ''),
			watchPercent: 0,
			downloaded: false,
			thumbnail: fi.thumbnail,
			url: fi.url,
			matchedIn
		});
	}

	// Title matches first, then channel, then description; newest first within each
	videos.sort((a, b) => {
		if (MATCH_ORDER[a.matchedIn] !== MATCH_ORDER[b.matchedIn]) {
			return MATCH_ORDER[a.matchedIn] - MATCH_ORDER[b.matchedIn];
		}
		return (b.upload_date || '').localeCompare(a.upload_date || '');
	});

	return { channels, videos };
}
