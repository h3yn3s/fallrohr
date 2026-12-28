import { invalidateAll } from '$app/navigation';
import type { Channel } from '$lib/channel-types';

export type ChannelChange = {
	subscribed?: boolean;
	autoDownload?: boolean;
	/** null uses the default from the settings */
	keepUnwatched?: number | null;
	keepWatched?: number | null;
};

export async function updateChannel(channelId: string, change: ChannelChange) {
	await fetch(`/api/channels/${encodeURIComponent(channelId)}`, {
		method: 'PATCH',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(change)
	});
	await invalidateAll();
}

/** What the status icon stands for, in a colour and a sentence. */
export function channelStatus(channel: Channel): { color: string; text: string } {
	if (channel.subscribedAt) {
		return channel.lastError
			? {
					color: 'text-warning',
					text: `Subscribed through RSS, but the last check failed: ${channel.lastError}`
				}
			: { color: 'text-success', text: 'Subscribed through RSS. New videos show up here.' };
	}
	return {
		color: 'text-base-content/40',
		text: channel.feedUrl
			? 'Added manually. You can subscribe to it through RSS.'
			: 'Added manually. It has no RSS feed to subscribe to.'
	};
}
