import { JSONFilePreset } from 'lowdb/node';
import { join } from 'path';
import { copyFileSync } from 'fs';
import { migrateToChannels } from '$lib/server/channels';
import type { Channel } from '$lib/channel-types';
import type { YoutubeBlock } from '$lib/job-types';

export const DOWNLOAD_DIR = process.env.DATA_DIR || join(process.cwd(), 'downloads');

export interface VideoMeta {
	id: string;
	title: string;
	uploader: string;
	upload_date: string;
	duration: number;
	resolution: string;
	filesize_approx: number | null;
	thumbnail: string;
	webpage_url: string;
	description: string;
	downloaded_at: string;
	watch_progress: number;
	last_watched_at: string;
	local: boolean;
	seen: boolean;
	channelId: string;
	// Chromecast compatibility: 'ok' = file is castable on the selected
	// castTarget (checked or converted), 'failed' = conversion failed (see
	// castError), 'skipped' = the user doesn't want it converted. Unset = not
	// checked yet.
	castStatus?: 'ok' | 'failed' | 'skipped';
	castError?: string;
	// The user asked to convert this video. It is converted even if it is watched
	// or automatic conversion is off. Cleared once castStatus is set.
	castRequested?: boolean;
}

export function isWatched(v: VideoMeta): boolean {
	return v.duration > 0 && (v.watch_progress / v.duration) * 100 > 95;
}

export interface FeedItem {
	videoId: string;
	title: string;
	channelName: string;
	channelId: string;
	published: string;
	thumbnail: string;
	url: string;
}

// Which Chromecast videos have to play on, see $lib/server/cast-targets
export type CastTarget = 'standard' | 'ultra';

export interface Settings {
	keepUnwatched: number;
	keepWatched: number;
	maxResolution: number;
	defaultView: 'grid' | 'list';
	castConversion: boolean;
	castTarget: CastTarget;
	conversionThreads: number;
	conversionPaused?: boolean;
}

export interface DbSchema {
	videos: VideoMeta[];
	channels: Channel[];
	feedItems: FeedItem[];
	settings: Settings;
	youtubeBlock?: YoutubeBlock | null;
}

const DB_PATH = join(DOWNLOAD_DIR, 'db.json');

// Copy of the database from before subscriptions were merged into channels
const PRE_CHANNELS_BACKUP = join(DOWNLOAD_DIR, 'db.before-channels.json');

type Db = Awaited<ReturnType<typeof JSONFilePreset<DbSchema>>>;
let dbPromise: Promise<Db> | null = null;

/** One shared instance, also for callers that arrive while it is still loading. */
export function getDb(): Promise<Db> {
	dbPromise ??= openDb().catch((e) => {
		dbPromise = null;
		throw e;
	});
	return dbPromise;
}

async function openDb(): Promise<Db> {
	const dbInstance = await JSONFilePreset<DbSchema>(DB_PATH, {
		videos: [],
		channels: [],
		feedItems: [],
		settings: {
			keepUnwatched: 5,
			keepWatched: 3,
			maxResolution: 1080,
			defaultView: 'grid' as const,
			castConversion: true,
			castTarget: 'standard' as const,
			conversionThreads: 2
		}
	});
	dbInstance.data.feedItems ??= [];
	dbInstance.data.settings ??= {
		keepUnwatched: 5,
		keepWatched: 3,
		maxResolution: 1080,
		defaultView: 'grid',
		castConversion: true,
		castTarget: 'standard',
		conversionThreads: 2
	};
	dbInstance.data.settings.maxResolution ??= 1080;
	dbInstance.data.settings.defaultView ??= 'grid';
	dbInstance.data.settings.castConversion ??= true;
	dbInstance.data.settings.castTarget ??= 'standard';
	dbInstance.data.settings.conversionThreads ??= 2;
	// Audio-only (m4a) extraction was removed
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const legacy = dbInstance.data.settings as any;
	delete legacy.audioExtraction;
	delete legacy.audioBitrate;
	for (const v of dbInstance.data.videos) {
		v.local ??= true;
		v.last_watched_at ??= '';
		v.seen ??= true;
	}
	if (!dbInstance.data.channels) {
		copyFileSync(DB_PATH, PRE_CHANNELS_BACKUP);
		migrateToChannels(dbInstance.data);
		await dbInstance.write();
	}
	return dbInstance;
}
