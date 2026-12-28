import { getDb } from '$lib/db';
import type { ChannelSummary } from '$lib/channel-types';

async function loadChannels(): Promise<ChannelSummary[]> {
	const db = await getDb();
	const downloaded = new Set<string>();
	const counts = new Map<string, { downloaded: number; feedOnly: number }>();
	for (const c of db.data.channels) counts.set(c.channelId, { downloaded: 0, feedOnly: 0 });

	for (const v of db.data.videos) {
		if (!v.local) continue;
		downloaded.add(v.id);
		const count = counts.get(v.channelId);
		if (count) count.downloaded++;
	}
	for (const item of db.data.feedItems) {
		const count = counts.get(item.channelId);
		if (count && !downloaded.has(item.videoId)) count.feedOnly++;
	}

	return db.data.channels
		.map((c) => {
			const count = counts.get(c.channelId)!;
			return {
				...c,
				downloadedCount: count.downloaded,
				totalCount: count.downloaded + count.feedOnly
			};
		})
		.sort((a, b) => a.channelName.localeCompare(b.channelName));
}

export function load() {
	return { channels: loadChannels() };
}
