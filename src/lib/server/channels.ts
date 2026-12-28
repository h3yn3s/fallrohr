import { createHash } from 'crypto';
import type { Channel } from '$lib/channel-types';
import type { DbSchema } from '$lib/db';

/** YouTube channels have a feed address that follows from their id. Others have none. */
export function feedUrlFor(channelId: string): string | null {
	return /^UC[\w-]{22}$/.test(channelId)
		? `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`
		: null;
}

export function findChannel(data: DbSchema, channelId: string): Channel | undefined {
	return data.channels.find((c) => c.channelId === channelId);
}

/** Return the channel with this id. Adds it as a manual channel if it is new. */
export function ensureChannel(data: DbSchema, channelId: string, name: string): Channel {
	let channel = findChannel(data, channelId);
	if (!channel) {
		channel = {
			channelId,
			channelName: name || channelId,
			feedUrl: feedUrlFor(channelId),
			addedAt: new Date().toISOString(),
			subscribedAt: null
		};
		data.channels.push(channel);
	}
	return channel;
}

/**
 * The channel id to store on a video. Uploads and some sites have no channel id,
 * so those videos are grouped by uploader name. Empty when that is missing too.
 */
export function channelIdForVideo(data: DbSchema, channelId: string, uploader: string): string {
	if (channelId) return ensureChannel(data, channelId, uploader).channelId;
	if (!uploader) return '';
	const sameName = data.channels.find((c) => c.channelName === uploader);
	if (sameName) return sameName.channelId;
	const localId = `local-${createHash('sha256').update(uploader).digest('hex').slice(0, 12)}`;
	return ensureChannel(data, localId, uploader).channelId;
}

interface LegacySubscription {
	channelId: string;
	channelName: string;
	addedAt: string;
	autoDownload?: boolean;
}

/** Databases from before channels were stored had a list of subscriptions instead. */
export function migrateToChannels(data: DbSchema) {
	const legacy = data as DbSchema & {
		subscriptions?: LegacySubscription[];
		cronLog?: unknown;
		cronLogAggregated?: unknown;
	};
	data.channels = [];
	for (const sub of legacy.subscriptions ?? []) {
		const channel = ensureChannel(data, sub.channelId, sub.channelName);
		channel.addedAt = sub.addedAt;
		// Subscriptions to other sites were possible, but their feed never worked
		if (channel.feedUrl) {
			channel.subscribedAt = sub.addedAt;
			channel.autoDownload = sub.autoDownload ?? false;
		}
	}
	for (const item of data.feedItems) {
		if (item.channelId) ensureChannel(data, item.channelId, item.channelName);
	}
	// Videos with a channel id first, so that the others can join them by name
	for (const v of data.videos) {
		v.channelId ??= data.feedItems.find((f) => f.videoId === v.id)?.channelId ?? '';
		if (v.channelId) ensureChannel(data, v.channelId, v.uploader);
	}
	for (const v of data.videos) v.channelId = channelIdForVideo(data, v.channelId, v.uploader);

	delete legacy.subscriptions;
	// Channel checks are recorded in the activity history
	delete legacy.cronLog;
	delete legacy.cronLogAggregated;
}

/** Only videos published from now on are downloaded automatically. */
export function subscribeTo(channel: Channel) {
	channel.subscribedAt = new Date().toISOString();
}

/** Stop checking the feed. Videos and keep limits stay. */
export function unsubscribeFrom(channel: Channel) {
	channel.subscribedAt = null;
	channel.autoDownload = false;
	channel.lastCheckedAt = undefined;
	channel.lastError = undefined;
}
