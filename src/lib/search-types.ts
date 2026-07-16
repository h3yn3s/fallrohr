export interface ChannelHit {
	channelId: string;
	channelName: string;
	downloadedCount: number;
	isSubscribed: boolean;
}

export interface VideoHit {
	id: string;
	title: string;
	uploader: string;
	duration: number;
	upload_date: string;
	watchPercent: number;
	downloaded: boolean;
	thumbnail: string;
	url: string;
	matchedIn: 'title' | 'channel' | 'description';
}

export interface SearchResults {
	channels: ChannelHit[];
	videos: VideoHit[];
}
