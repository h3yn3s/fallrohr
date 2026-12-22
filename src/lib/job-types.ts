// Types shared by the server and the Jobs window

export type ActivityType = 'download' | 'conversion' | 'cleanup' | 'feeds' | 'system';

export type ActivityStatus =
	| 'running'
	| 'done'
	| 'failed'
	| 'cancelled'
	// Fallrohr stopped or crashed before the job finished
	| 'interrupted';

export interface ActivityEntry {
	id: string;
	type: ActivityType;
	status: ActivityStatus;
	/** When it was queued or started */
	at: string;
	endedAt?: string;
	title: string;
	videoId?: string;
	/** Who or what triggered it */
	source?: string;
	/** One sentence: what happened and why */
	summary?: string;
	/** Label/value pairs for the details view */
	facts?: [string, string][];
	/** Last output lines of a failed command */
	log?: string[];
	/** Nothing changed (e.g. a channel check without new videos); hidden by default */
	routine?: boolean;
	/** Change in used disk space, in bytes */
	diskDelta?: number;
}

export interface ActivitySummary {
	downloaded: number;
	converted: number;
	removed: number;
	failed: number;
	diskDelta: number;
}

export interface ActivityPage {
	entries: ActivityEntry[];
	hasMore: boolean;
	/** Totals for the last 24 hours */
	summary: ActivitySummary;
}

export interface QueueJob {
	id: number;
	videoUrl: string;
	videoId?: string;
	title?: string;
	status: 'queued' | 'metadata' | 'downloading' | 'done' | 'error' | 'cancelled';
	progress: number;
	source: string;
	queuedAt: string;
	startedAt?: string;
	speed?: string;
	eta?: string;
}

export type ConversionPlan = 'none' | 'audio' | 'full';

export interface CurrentConversion {
	id: string;
	title: string;
	mode: ConversionPlan;
	progress: number;
	startedAt: string;
	/** Why it is converted, e.g. "video is AV1, needs H.264" */
	reason: string;
	from: string;
	/** Seconds of video converted per second, pauses excluded. 0 = not known yet */
	speed: number;
	etaSec: number | null;
}

export interface ConversionStatus {
	enabled: boolean;
	paused: boolean;
	current: CurrentConversion | null;
	/** Videos not looked at yet; most may turn out fine as they are */
	checking: number;
	/** Waiting for an audio-only fix, which takes seconds to minutes */
	queuedAudio: number;
	/** Waiting for a full re-encode, which can take hours */
	queuedFull: number;
	/** Playing time of the videos that wait for a full re-encode */
	queuedFullDurationSec: number;
	queuedBytes: number;
	failed: number;
	skipped: number;
	/** Unchecked videos that automatic conversion leaves out because they are watched */
	watched: number;
}

/** What the menu of a single video shows. 'idle' = the user can ask for a conversion */
export interface VideoConversion {
	state: 'idle' | 'checking' | 'waiting' | 'converting' | 'ok' | 'failed';
	progress?: number;
}

export interface ConversionVideo {
	id: string;
	title: string;
	duration: number;
	error?: string;
	plan?: ConversionPlan;
	reason?: string;
	size?: number;
}

export interface ConversionLists {
	queue: ConversionVideo[];
	failed: ConversionVideo[];
	skipped: ConversionVideo[];
}

/** YouTube refused requests, so Fallrohr leaves it alone for a while */
export interface YoutubeBlock {
	since: string;
	until: string;
	/** Blocks in a row without a successful download in between */
	strikes: number;
	/** What yt-dlp reported */
	reason: string;
}

export interface FeedCheckStatus {
	running: boolean;
	lastRunAt: string | null;
	nextRunAt: string | null;
}
