export interface Channel {
	channelId: string;
	channelName: string;
	/** RSS feed address, null when the channel has none and can't be subscribed to */
	feedUrl: string | null;
	addedAt: string;
	/** Null when the channel only exists because a video of it was added by hand */
	subscribedAt: string | null;
	autoDownload?: boolean;
	/** Override the keep limits from the settings */
	keepUnwatched?: number;
	keepWatched?: number;
	lastCheckedAt?: string;
	/** Why the last feed check failed, unset when it worked */
	lastError?: string;
}

export interface ChannelSummary extends Channel {
	downloadedCount: number;
	totalCount: number;
}

/** Nothing would be lost by removing it: no subscription and no downloaded videos. */
export function isEmptyChannel(channel: Pick<ChannelSummary, 'subscribedAt' | 'downloadedCount'>) {
	return !channel.subscribedAt && channel.downloadedCount === 0;
}
