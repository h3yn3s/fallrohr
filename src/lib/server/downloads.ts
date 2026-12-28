import { spawn, type ChildProcess } from 'child_process';
import { createHash } from 'crypto';
import { mkdirSync, writeFileSync, unlinkSync, readdirSync, existsSync, statSync } from 'fs';
import { join } from 'path';
import { getDb, DOWNLOAD_DIR, type VideoMeta } from '$lib/db';
import { channelIdForVideo } from '$lib/server/channels';
import { runCleanup } from '$lib/server/cleanup';
import { generateThumbnail, probeResolution } from '$lib/server/media';
import { enqueueConversion, cancelConversion } from '$lib/server/convert';
import { startActivity, finishActivity } from '$lib/server/activity';
import { emit } from '$lib/server/events';
import { downloadFormatArgs } from '$lib/server/cast-targets';
import {
	findBlock,
	getYoutubeBlock,
	isSingleYoutubeVideo,
	isYoutubeUrl,
	onYoutubeResume,
	pauseLeft,
	reportBlock,
	reportSuccess,
	requestArgs,
	startPause
} from '$lib/server/youtube';
import { formatBytes, formatSeconds } from '$lib/format';
import type { QueueJob } from '$lib/job-types';

export interface MetaOverrides {
	title?: string;
	uploader?: string;
	uploadDate?: string;
}

export interface DownloadJob extends QueueJob {
	metaOverrides?: MetaOverrides;
	logs: string[];
	/** Open history entry, unset once the outcome is recorded */
	activityId?: string;
	facts: [string, string][];
	fileSize?: number;
	finishedAt?: number;
}

const jobs: DownloadJob[] = [];
const activeProcs = new Map<number, ChildProcess>();
const activeTimers = new Map<number, ReturnType<typeof setTimeout>>();
let nextId = 1;
let processing = false;
let pauseTimer: ReturnType<typeof setTimeout> | null = null;

const METADATA_TIMEOUT = 2 * 60 * 1000; // 2 minutes for metadata
const DOWNLOAD_TIMEOUT = 60 * 60 * 1000; // 60 minutes for download

function setJobTimeout(job: DownloadJob, ms: number, label: string) {
	clearJobTimeout(job.id);
	activeTimers.set(
		job.id,
		setTimeout(() => {
			console.error(`[queue] job#${job.id} ${label} timed out after ${ms / 1000}s`);
			const proc = activeProcs.get(job.id);
			if (proc) {
				proc.kill('SIGTERM');
				setTimeout(() => {
					if (!proc.killed) proc.kill('SIGKILL');
				}, 5000);
			}
			activeProcs.delete(job.id);
			activeTimers.delete(job.id);
			job.status = 'error';
			markFinished(job);
			jobLog(job, `Timed out during ${label}`);
			jobUpdate(job);
			if (isYoutubeUrl(job.videoUrl)) startPause();
			processNext();
		}, ms)
	);
}

function clearJobTimeout(jobId: number) {
	const timer = activeTimers.get(jobId);
	if (timer) {
		clearTimeout(timer);
		activeTimers.delete(jobId);
	}
}

function toPublic(job: DownloadJob): QueueJob {
	return {
		id: job.id,
		videoUrl: job.videoUrl,
		videoId: job.videoId,
		title: job.title,
		status: job.status,
		progress: job.progress,
		source: job.source,
		queuedAt: job.queuedAt,
		startedAt: job.startedAt,
		speed: job.speed,
		eta: job.eta
	};
}

export function getQueue(): QueueJob[] {
	return jobs.map(toPublic);
}

/** Recent output of every unfinished or failed job, for browsers that just connected. */
export function getRecentLogs(): Record<number, string[]> {
	const logs: Record<number, string[]> = {};
	for (const j of jobs) {
		if (j.status === 'done' || j.status === 'cancelled') continue;
		// Lines still waiting in the batch reach the new client with the next flush
		const pending = pendingLogs.get(j.id)?.length ?? 0;
		logs[j.id] = j.logs.slice(0, j.logs.length - pending).slice(-200);
	}
	return logs;
}

function isSafeUrl(s: string): boolean {
	try {
		const u = new URL(s);
		return u.protocol === 'http:' || u.protocol === 'https:';
	} catch {
		return false;
	}
}

export function enqueue(
	videoUrl: string,
	videoId?: string,
	metaOverrides?: MetaOverrides,
	source = 'You'
): DownloadJob {
	if (!isSafeUrl(videoUrl)) {
		throw new Error('Invalid URL: only http/https allowed');
	}
	// Deduplicate: if same URL or videoId is already queued/active, return existing
	const existing = jobs.find(
		(j) =>
			(j.status === 'queued' || j.status === 'metadata' || j.status === 'downloading') &&
			(j.videoUrl === videoUrl || (videoId && j.videoId === videoId))
	);
	if (existing) {
		console.log(`[queue] dedup hit job#${existing.id} for ${videoUrl}`);
		return existing;
	}

	const job: DownloadJob = {
		id: nextId++,
		videoUrl,
		videoId,
		metaOverrides,
		title: metaOverrides?.title,
		status: 'queued',
		progress: 0,
		logs: [],
		source,
		queuedAt: new Date().toISOString(),
		facts: []
	};
	job.activityId = startActivity({
		type: 'download',
		title: job.title ?? videoUrl,
		videoId,
		source
	});
	jobs.push(job);
	console.log(
		`[queue] enqueued job#${job.id} url=${videoUrl} queue_depth=${jobs.filter((j) => j.status === 'queued').length}`
	);
	emit('queue', getQueue());

	if (!processing) processNext();
	return job;
}

export function cancelJob(jobId: number) {
	const job = jobs.find((j) => j.id === jobId);
	if (!job) return;
	console.log(`[queue] cancel job#${jobId} (was ${job.status})`);

	const wasActive = job.status === 'metadata' || job.status === 'downloading';

	if (wasActive) {
		clearJobTimeout(jobId);
		const proc = activeProcs.get(jobId);
		if (proc) {
			proc.kill('SIGTERM');
			activeProcs.delete(jobId);
		}
	}

	job.status = 'cancelled';
	markFinished(job);
	jobLog(job, 'Cancelled.');
	jobUpdate(job);
	void cleanupFiles(job.videoId);

	if (wasActive) {
		if (isYoutubeUrl(job.videoUrl)) startPause();
		processNext();
	}
}

export function cancelAll() {
	console.log(`[queue] cancelAll called`);
	const active = jobs.filter(
		(j) => j.status === 'queued' || j.status === 'metadata' || j.status === 'downloading'
	);
	for (const job of active) {
		clearJobTimeout(job.id);
		const proc = activeProcs.get(job.id);
		if (proc) {
			proc.kill('SIGTERM');
			activeProcs.delete(job.id);
		}
		job.status = 'cancelled';
		markFinished(job);
		void cleanupFiles(job.videoId);
	}
	processing = false;
	emit('queue', getQueue());
}

/** Remove what a cancelled or failed download left behind, but never a finished earlier one. */
async function cleanupFiles(videoId?: string) {
	if (!videoId) return;
	const db = await getDb();
	const keep = db.data.videos.some((v) => v.id === videoId && v.local)
		? [`${videoId}.mp4`, `${videoId}.jpg`]
		: [];
	try {
		for (const file of readdirSync(DOWNLOAD_DIR)) {
			if (file.startsWith(videoId) && !keep.includes(file)) {
				try {
					unlinkSync(join(DOWNLOAD_DIR, file));
				} catch {
					// may not exist
				}
			}
		}
	} catch {
		// dir may not exist
	}
}

// Throttled log batching — only logs are noisy, everything else is immediate
const pendingLogs = new Map<number, string[]>();
let logFlushTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleLogFlush() {
	if (logFlushTimer) return;
	logFlushTimer = setTimeout(flushLogs, 1000);
}

function flushLogs() {
	logFlushTimer = null;
	for (const [jobId, lines] of pendingLogs) {
		emit('log', { id: jobId, lines });
	}
	pendingLogs.clear();
}

function jobLog(job: DownloadJob, msg: string) {
	job.logs.push(msg);
	const pending = pendingLogs.get(job.id);
	if (pending) {
		pending.push(msg);
	} else {
		pendingLogs.set(job.id, [msg]);
	}
	scheduleLogFlush();
}

// Throttled progress updates — yt-dlp can emit dozens of progress lines per second
const pendingUpdates = new Map<number, DownloadJob>();
let updateFlushTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleUpdateFlush() {
	if (updateFlushTimer) return;
	updateFlushTimer = setTimeout(flushUpdates, 500);
}

function flushUpdates() {
	updateFlushTimer = null;
	for (const [, job] of pendingUpdates) {
		emit('update', toPublic(job));
	}
	pendingUpdates.clear();
}

function jobUpdate(job: DownloadJob) {
	// Status changes are sent immediately; progress-only updates are throttled
	if (job.status !== 'downloading' || job.progress >= 100) {
		pendingUpdates.delete(job.id);
		emit('update', toPublic(job));
	} else {
		pendingUpdates.set(job.id, job);
		scheduleUpdateFlush();
	}
}

function pruneFinished() {
	// Remove done/error/cancelled jobs older than 5 minutes
	const cutoff = Date.now() - 5 * 60 * 1000;
	for (let i = jobs.length - 1; i >= 0; i--) {
		const j = jobs[i];
		if (
			(j.status === 'done' || j.status === 'error' || j.status === 'cancelled') &&
			j.finishedAt &&
			j.finishedAt < cutoff
		) {
			jobs.splice(i, 1);
		}
	}
}

function markFinished(job: DownloadJob) {
	job.finishedAt = Date.now();
	// Callers still log the reason after this, so record once they are through
	queueMicrotask(() => recordOutcome(job));
}

/** Close the history entry. Runs once per job, later calls are ignored. */
function recordOutcome(job: DownloadJob) {
	if (!job.activityId) return;
	const id = job.activityId;
	job.activityId = undefined;

	const lines = job.logs.filter((l) => !/^\[download\]\s+[\d.]+%/.test(l));
	const facts: [string, string][] = [['URL', job.videoUrl], ...job.facts];
	if (job.startedAt) {
		const started = Date.parse(job.startedAt);
		facts.push(['Waited', formatSeconds((started - Date.parse(job.queuedAt)) / 1000)]);
		facts.push(['Took', formatSeconds((Date.now() - started) / 1000)]);
	}
	const common = { title: job.title ?? job.videoUrl, videoId: job.videoId, facts };

	if (job.status === 'done') {
		finishActivity(id, {
			...common,
			status: 'done',
			summary: job.fileSize
				? `Downloaded, ${formatBytes(job.fileSize)}.`
				: job.videoId
					? 'yt-dlp reported success, but no video file was found.'
					: lines.at(-1),
			diskDelta: job.fileSize
		});
	} else if (job.status === 'cancelled') {
		finishActivity(id, { ...common, status: 'cancelled', summary: 'Cancelled by you.' });
	} else {
		const error = lines.findLast((l) => l.startsWith('ERROR:')) ?? lines.at(-1);
		finishActivity(id, {
			...common,
			status: 'failed',
			summary: error?.slice(0, 500) ?? 'Download failed.',
			log: lines.slice(-30)
		});
	}
}

const PLAYLIST_HOSTS = [
	'youtube.com',
	'youtu.be',
	'vimeo.com',
	'dailymotion.com',
	'soundcloud.com',
	'bandcamp.com',
	'twitch.tv'
];

function mayHavePlaylist(url: string): boolean {
	try {
		const hostname = new URL(url).hostname.replace(/^www\./, '');
		return PLAYLIST_HOSTS.some((h) => hostname === h || hostname.endsWith('.' + h));
	} catch {
		return true;
	}
}

function isActive(job: DownloadJob): boolean {
	return job.status === 'metadata' || job.status === 'downloading';
}

/** Whether YouTube is blocking us. If so, the job goes back to the queue until the hold ends. */
function requeueIfBlocked(job: DownloadJob, output: string[]): boolean {
	if (!isYoutubeUrl(job.videoUrl)) return false;
	const reason = findBlock(output);
	if (!reason) return false;
	reportBlock(reason);
	job.status = 'queued';
	job.startedAt = undefined;
	job.progress = 0;
	job.speed = undefined;
	job.eta = undefined;
	jobLog(job, 'YouTube is blocking requests. This download waits and is tried again later.');
	// To the back, so that one troublesome video can't keep blocking the others
	jobs.splice(jobs.indexOf(job), 1);
	jobs.push(job);
	emit('queue', getQueue());
	processNext();
	return true;
}

onYoutubeResume(() => {
	if (!processing) processNext();
});

function processNext() {
	pruneFinished();
	if (pauseTimer) clearTimeout(pauseTimer);
	pauseTimer = null;
	// One at a time, also when a stopped command reports its end late
	if (jobs.some(isActive)) return;

	// Other sites don't have to wait for YouTube
	const blocked = getYoutubeBlock() !== null;
	const pause = pauseLeft();
	const job = jobs.find(
		(j) => j.status === 'queued' && ((!blocked && pause === 0) || !isYoutubeUrl(j.videoUrl))
	);
	if (!job && !blocked && jobs.some((j) => j.status === 'queued')) {
		processing = false;
		pauseTimer = setTimeout(processNext, pause);
		pauseTimer.unref();
		console.log(`[queue] next YouTube video in ${Math.ceil(pause / 1000)}s`);
		return;
	}
	if (!job) {
		processing = false;
		console.log(`[queue] idle — no more queued jobs (${jobs.length} total in list)`);
		return;
	}

	processing = true;
	console.log(
		`[queue] processing job#${job.id} (${jobs.filter((j) => j.status === 'queued').length} queued remaining)`
	);
	runJob(job);
}

function runJob(job: DownloadJob) {
	mkdirSync(DOWNLOAD_DIR, { recursive: true });

	job.status = 'metadata';
	job.startedAt = new Date().toISOString();
	jobUpdate(job);

	// Skip playlist resolve when we already know it's a single video
	// or when the URL isn't from a platform that supports playlists
	if (job.videoId || !mayHavePlaylist(job.videoUrl) || isSingleYoutubeVideo(job.videoUrl)) {
		runSingleVideo(job);
		return;
	}

	jobLog(job, 'Resolving URL...');

	// Step 1: Flat-playlist resolve to detect playlists
	const resolveArgs = [
		'--flat-playlist',
		'--dump-json',
		...requestArgs(job.videoUrl),
		'--',
		job.videoUrl
	];
	jobLog(job, `$ yt-dlp ${resolveArgs.join(' ')}`);
	const resolveStart = performance.now();
	console.log(`[cmd] job#${job.id} spawn: yt-dlp --flat-playlist --dump-json`);
	const resolveProc = spawn('yt-dlp', resolveArgs);
	activeProcs.set(job.id, resolveProc);
	setJobTimeout(job, METADATA_TIMEOUT, 'resolve');
	let resolveBuf = '';
	const errors: string[] = [];

	resolveProc.stdout.on('data', (chunk: Buffer) => {
		resolveBuf += chunk.toString();
	});

	resolveProc.stderr.on('data', (chunk: Buffer) => {
		for (const line of chunk.toString().split('\n').filter(Boolean)) {
			console.error(`[yt-dlp] job#${job.id} resolve: ${line}`);
			errors.push(line);
			jobLog(job, line);
		}
	});

	resolveProc.on('close', (code) => {
		if (isYoutubeUrl(job.videoUrl)) startPause();
		activeProcs.delete(job.id);
		clearJobTimeout(job.id);
		const resolveSec = ((performance.now() - resolveStart) / 1000).toFixed(1);
		console.log(`[cmd] job#${job.id} flat-playlist exited code=${code} after ${resolveSec}s`);
		// Cancelled or timed out, which has been dealt with
		if (!isActive(job)) return;

		if (code !== 0) {
			if (requeueIfBlocked(job, errors)) return;
			job.status = 'error';
			markFinished(job);
			console.error(`[cmd] job#${job.id} flat-playlist FAILED url=${job.videoUrl}`);
			jobLog(job, 'Failed to resolve URL');
			jobUpdate(job);
			processNext();
			return;
		}

		const entries = resolveBuf
			.trim()
			.split('\n')
			.filter(Boolean)
			.map((line) => {
				try {
					return JSON.parse(line);
				} catch {
					return null;
				}
			})
			.filter(Boolean) as Record<string, unknown>[];

		if (entries.length === 0) {
			job.status = 'error';
			markFinished(job);
			jobLog(job, 'No videos found');
			jobUpdate(job);
			processNext();
			return;
		}

		if (entries.length > 1) {
			// Playlist detected — enqueue each video individually
			jobLog(job, `Playlist with ${entries.length} videos — queueing each...`);
			for (const entry of entries) {
				const videoUrl = (entry.url ?? entry.webpage_url ?? entry.original_url) as string;
				const videoId = entry.id as string | undefined;
				if (videoUrl)
					enqueue(videoUrl, videoId, job.metaOverrides, `Playlist, added by: ${job.source}`);
			}
			job.status = 'done';
			job.title = `Playlist (${entries.length} videos)`;
			markFinished(job);
			jobUpdate(job);
			processNext();
			return;
		}

		// Single video — proceed to full metadata + download
		runSingleVideo(job);
	});

	resolveProc.on('error', (err) => {
		job.status = 'error';
		markFinished(job);
		console.error(`[cmd] job#${job.id} flat-playlist spawn error:`, err.message);
		jobLog(job, err.message);
		jobUpdate(job);
		processNext();
	});
}

function runSingleVideo(job: DownloadJob) {
	jobLog(job, 'Fetching video metadata...');

	const metaArgs = [
		'--dump-json',
		'--no-download',
		...requestArgs(job.videoUrl),
		'--',
		job.videoUrl
	];
	jobLog(job, `$ yt-dlp ${metaArgs.join(' ')}`);
	const metaStart = performance.now();
	console.log(`[cmd] job#${job.id} spawn: yt-dlp --dump-json --no-download`);
	const metaProc = spawn('yt-dlp', metaArgs);
	activeProcs.set(job.id, metaProc);
	setJobTimeout(job, METADATA_TIMEOUT, 'metadata');
	let jsonBuf = '';
	const errors: string[] = [];

	metaProc.stdout.on('data', (chunk: Buffer) => {
		jsonBuf += chunk.toString();
	});

	metaProc.stderr.on('data', (chunk: Buffer) => {
		for (const line of chunk.toString().split('\n').filter(Boolean)) {
			console.error(`[yt-dlp] job#${job.id} meta: ${line}`);
			errors.push(line);
			jobLog(job, line);
		}
	});

	metaProc.on('close', async (code) => {
		if (isYoutubeUrl(job.videoUrl)) startPause();
		activeProcs.delete(job.id);
		clearJobTimeout(job.id);
		const metaSec = ((performance.now() - metaStart) / 1000).toFixed(1);
		console.log(`[cmd] job#${job.id} metadata exited code=${code} after ${metaSec}s`);

		// Cancelled or timed out, which has been dealt with
		if (!isActive(job)) return;

		if (code !== 0) {
			if (requeueIfBlocked(job, errors)) return;
			job.status = 'error';
			markFinished(job);
			console.error(`[cmd] job#${job.id} metadata FAILED url=${job.videoUrl}`);
			jobLog(job, 'Failed to fetch metadata');
			jobUpdate(job);
			processNext();
			return;
		}

		let info: Record<string, unknown>;
		try {
			info = JSON.parse(jsonBuf);
		} catch {
			job.status = 'error';
			markFinished(job);
			jobLog(job, 'Failed to parse metadata JSON');
			jobUpdate(job);
			processNext();
			return;
		}

		const rawId = info.id as string;
		const isCleanId = rawId && rawId.length <= 40 && info.extractor_key !== 'Generic';
		const videoId = isCleanId
			? rawId
			: createHash('sha256').update(job.videoUrl).digest('hex').slice(0, 12);
		const thumbUrl = info.thumbnail as string;
		// Apply metadata overrides
		if (job.metaOverrides?.title) info.title = job.metaOverrides.title;
		if (job.metaOverrides?.uploader) {
			info.uploader = job.metaOverrides.uploader;
			info.channel = job.metaOverrides.uploader;
		}
		if (job.metaOverrides?.uploadDate)
			info.upload_date = job.metaOverrides.uploadDate.replace(/-/g, '');
		job.videoId = videoId;
		// A re-download replaces the file, so drop any conversion of the old one
		cancelConversion(videoId);
		job.title = info.title as string;
		job.status = 'downloading';
		jobUpdate(job);

		jobLog(job, `Video: ${info.title}`);
		jobLog(job, `Uploader: ${info.uploader}`);

		// Download thumbnail
		if (thumbUrl) {
			jobLog(job, 'Saving thumbnail...');
			fetch(thumbUrl)
				.then((r) => r.arrayBuffer())
				.then((buf) => {
					writeFileSync(join(DOWNLOAD_DIR, `${videoId}.jpg`), Buffer.from(buf));
					jobLog(job, 'Thumbnail saved.');
				})
				.catch(() => jobLog(job, 'Warning: failed to save thumbnail'));
		}

		// Download video
		const outPath = join(DOWNLOAD_DIR, `${videoId}.mp4`);
		const db = await getDb();
		const castMode = db.data.settings.castConversion !== false;
		// In cast mode prefer formats the selected Chromecast plays directly, so
		// most downloads need no re-encode at all.
		const { maxRes, args: formatArgs } = downloadFormatArgs(
			db.data.settings.maxResolution || 1080,
			castMode ? db.data.settings.castTarget : null
		);
		const dlArgs = [
			...formatArgs,
			...requestArgs(job.videoUrl),
			'--merge-output-format',
			'mp4',
			'--newline',
			'-o',
			outPath,
			'--',
			job.videoUrl
		];
		jobLog(job, `$ yt-dlp ${dlArgs.join(' ')}`);
		const dlStart = performance.now();
		console.log(`[cmd] job#${job.id} spawn: yt-dlp download (maxRes=${maxRes})`);
		const dlProc = spawn('yt-dlp', dlArgs);
		activeProcs.set(job.id, dlProc);
		setJobTimeout(job, DOWNLOAD_TIMEOUT, 'download');

		const dlErrors: string[] = [];

		dlProc.stdout.on('data', (chunk: Buffer) => {
			for (const line of chunk.toString().split('\n').filter(Boolean)) {
				jobLog(job, line);
				const match = line.match(/(\d+\.?\d*)%/);
				if (match) {
					job.progress = parseFloat(match[1]);
					job.speed = line.match(/ at\s+(\S+\/s)/)?.[1];
					job.eta = line.match(/ETA\s+([\d:]+)/)?.[1];
					jobUpdate(job);
				}
			}
		});

		dlProc.stderr.on('data', (chunk: Buffer) => {
			for (const line of chunk.toString().split('\n').filter(Boolean)) {
				console.error(`[yt-dlp] job#${job.id} dl: ${line}`);
				dlErrors.push(line);
				jobLog(job, line);
			}
		});

		dlProc.on('close', async (dlCode) => {
			if (isYoutubeUrl(job.videoUrl)) startPause();
			activeProcs.delete(job.id);
			clearJobTimeout(job.id);
			const dlSec = ((performance.now() - dlStart) / 1000).toFixed(1);
			console.log(`[cmd] job#${job.id} download exited code=${dlCode} after ${dlSec}s`);

			// Cancelled or timed out, which has been dealt with
			if (!isActive(job)) return;

			try {
				if (dlCode !== 0 && requeueIfBlocked(job, dlErrors)) return;
				const db = await getDb();

				if (dlCode === 0) {
					if (isYoutubeUrl(job.videoUrl)) reportSuccess();
					job.status = 'done';
					job.progress = 100;

					// Generate thumbnail from video if not already saved
					const thumbPath = join(DOWNLOAD_DIR, `${videoId}.jpg`);
					if (!existsSync(thumbPath)) {
						try {
							await generateThumbnail(outPath, thumbPath);
							jobLog(job, 'Thumbnail generated from video.');
						} catch {
							jobLog(job, 'Warning: failed to generate thumbnail');
						}
					}

					const existing = db.data.videos.find((v) => v.id === videoId);
					const actualRes = await probeResolution(outPath);

					const meta: VideoMeta = {
						id: videoId,
						title: info.title as string,
						uploader: (info.uploader ?? info.channel ?? '') as string,
						upload_date: (info.upload_date ?? '') as string,
						duration: (info.duration ?? 0) as number,
						resolution: actualRes || ((info.resolution ?? '') as string),
						filesize_approx: (info.filesize_approx as number) ?? null,
						thumbnail: (info.thumbnail ?? '') as string,
						webpage_url: (info.webpage_url ?? '') as string,
						description: (info.description ?? '') as string,
						downloaded_at: new Date().toISOString(),
						watch_progress: existing?.watch_progress ?? 0,
						last_watched_at: existing?.last_watched_at ?? '',
						local: true,
						seen: false,
						channelId: channelIdForVideo(
							db.data,
							(info.channel_id ?? '') as string,
							(info.uploader ?? info.channel ?? '') as string
						)
					};

					db.data.videos = db.data.videos.filter((v) => v.id !== videoId);
					db.data.videos.push(meta);
					await db.write();
					try {
						job.fileSize = statSync(outPath).size;
						job.facts.push(['Size', formatBytes(job.fileSize)]);
					} catch {
						// size is only informational
					}
					job.facts.push(['Channel', meta.uploader || 'Unknown']);
					job.facts.push(['Resolution', meta.resolution || 'unknown']);
					await runCleanup('New download');
					if (castMode && meta.local) enqueueConversion(videoId);
				} else {
					job.status = 'error';
					console.error(`[cmd] job#${job.id} download FAILED url=${job.videoUrl}`);

					// Save as non-local so cron doesn't retry forever
					if (!db.data.videos.some((v) => v.id === videoId)) {
						db.data.videos.push({
							id: videoId,
							title: (info.title as string) ?? '',
							uploader: (info.uploader ?? info.channel ?? '') as string,
							upload_date: (info.upload_date ?? '') as string,
							duration: (info.duration ?? 0) as number,
							resolution: '',
							filesize_approx: null,
							thumbnail: (info.thumbnail ?? '') as string,
							webpage_url: (info.webpage_url ?? '') as string,
							description: '',
							downloaded_at: '',
							watch_progress: 0,
							last_watched_at: '',
							local: false,
							seen: true,
							channelId: channelIdForVideo(
								db.data,
								(info.channel_id ?? '') as string,
								(info.uploader ?? info.channel ?? '') as string
							)
						});
						await db.write();
					}
				}
			} catch (e) {
				job.status = 'error';
				jobLog(job, `Warning: failed to save metadata: ${e}`);
			}

			markFinished(job);
			jobUpdate(job);
			processNext();
		});

		dlProc.on('error', (err) => {
			job.status = 'error';
			markFinished(job);
			console.error(`[cmd] job#${job.id} download spawn error:`, err.message);
			jobLog(job, err.message);
			jobUpdate(job);
			processNext();
		});
	});

	metaProc.on('error', (err) => {
		job.status = 'error';
		markFinished(job);
		console.error(`[cmd] job#${job.id} metadata spawn error:`, err.message);
		jobLog(job, err.message);
		jobUpdate(job);
		processNext();
	});
}
