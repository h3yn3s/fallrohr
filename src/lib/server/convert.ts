// Background conversion of downloaded videos into a Chromecast-safe format.
//
// Target (works on every Cast device incl. 1st-gen Chromecast and Nest Hubs that
// can do 1080p): MP4 container, H.264 High profile, 8-bit yuv420p, <=1080p,
// <=60fps, AAC-LC audio. See https://developers.google.com/cast/docs/media
//
// Design:
// - One conversion at a time, ffmpeg runs at the lowest CPU priority (nice 19)
//   and idle IO priority, with a limited thread count. No timeout: a slow box
//   may take hours for one video and that is fine.
// - Files that are already compatible are left alone; files where only the
//   audio is wrong (e.g. Opus from YouTube) get a cheap audio-only re-encode
//   with the video stream copied.
// - Output goes to `<id>.cast.tmp.mp4` and is renamed over `<id>.mp4` only when
//   ffmpeg succeeded and the source is unchanged, so an interrupted run never
//   damages the original. On restart, leftover temp files are removed and the
//   video is picked up again (its castStatus was never set to 'ok').

import { spawn, execFile, type ChildProcess } from 'child_process';
import { existsSync, readdirSync, renameSync, statSync, unlinkSync } from 'fs';
import { setPriority } from 'os';
import { join } from 'path';
import { getDb, DOWNLOAD_DIR } from '$lib/db';
import { startActivity, finishActivity, recordActivity } from '$lib/server/activity';
import { emit } from '$lib/server/events';
import { formatBytes, formatSeconds } from '$lib/format';
import type {
	ConversionLists,
	ConversionPlan,
	ConversionStatus,
	ConversionVideo,
	CurrentConversion
} from '$lib/job-types';

const TMP_SUFFIX = '.cast.tmp.mp4';
const MAX_HEIGHT = 1080;
const MAX_WIDTH = 1920;
const MAX_FPS = 60;
// H.264 level 4.2 (1080p60) is the highest every 1080p Chromecast decodes
const MAX_LEVEL = 42;
const OK_AUDIO = new Set(['aac', 'mp3']);
const OK_PIX_FMT = new Set(['yuv420p', 'yuvj420p']);
const OK_H264_PROFILES = new Set(['constrained baseline', 'baseline', 'main', 'high']);

export interface StreamInfo {
	video?: {
		codec: string;
		profile: string;
		pixFmt: string;
		level: number;
		width: number;
		height: number;
		fps: number;
	};
	audio?: { codec: string };
	duration: number;
}

// Videos that still have to be probed, then videos that need converting
let toCheck: string[] = [];
let queue: string[] = [];
let checking = false;
const waiting = new Map<string, { plan: ConversionPlan; reason: string; size: number }>();
let current: CurrentConversion | null = null;
let currentProc: ChildProcess | null = null;
let running = false;
let initialized = false;
// Id -> reason of conversions whose ffmpeg was killed on purpose, so the exit
// isn't recorded as a failure
const stopped = new Map<string, string>();
// Time ffmpeg spent suspended, left out of speed and remaining time
let pausedSince = 0;
let pausedMs = 0;
let shuttingDown = false;

function parseFps(rate: string | undefined): number {
	if (!rate) return 0;
	const [n, d] = rate.split('/').map(Number);
	if (!n || !d) return 0;
	return n / d;
}

export function probeStreams(path: string): Promise<StreamInfo | null> {
	return new Promise((resolve) => {
		execFile(
			'ffprobe',
			['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path],
			{ timeout: 30000, maxBuffer: 10 * 1024 * 1024 },
			(err, stdout) => {
				if (err) return resolve(null);
				try {
					const data = JSON.parse(stdout);
					const streams = (data.streams ?? []) as Record<string, unknown>[];
					// Ignore cover-art "video" streams
					const v = streams.find(
						(s) =>
							s.codec_type === 'video' &&
							!(s.disposition as Record<string, number> | undefined)?.attached_pic
					);
					const a = streams.find((s) => s.codec_type === 'audio');
					resolve({
						video: v
							? {
									codec: String(v.codec_name ?? ''),
									profile: String(v.profile ?? '').toLowerCase(),
									pixFmt: String(v.pix_fmt ?? ''),
									level: Number(v.level ?? 0),
									width: Number(v.width ?? 0),
									height: Number(v.height ?? 0),
									fps: parseFps((v.avg_frame_rate as string) || (v.r_frame_rate as string))
								}
							: undefined,
						audio: a ? { codec: String(a.codec_name ?? '') } : undefined,
						duration: parseFloat(data.format?.duration ?? '0') || 0
					});
				} catch {
					resolve(null);
				}
			}
		);
	});
}

export function planConversion(info: StreamInfo): ConversionPlan {
	const v = info.video;
	if (v) {
		const videoOk =
			v.codec === 'h264' &&
			OK_H264_PROFILES.has(v.profile) &&
			OK_PIX_FMT.has(v.pixFmt) &&
			v.level <= MAX_LEVEL &&
			v.height <= MAX_HEIGHT &&
			v.width <= MAX_WIDTH &&
			v.fps <= MAX_FPS + 0.5;
		if (!videoOk) return 'full';
	}
	if (info.audio && !OK_AUDIO.has(info.audio.codec)) return 'audio';
	return 'none';
}

/** Say in words why planConversion wants to touch this file. */
export function explainPlan(info: StreamInfo): string {
	const v = info.video;
	const why: string[] = [];
	if (v) {
		if (v.codec !== 'h264') why.push(`video is ${v.codec.toUpperCase()}, needs H.264`);
		else {
			if (!OK_H264_PROFILES.has(v.profile)) why.push(`H.264 profile "${v.profile}" not supported`);
			if (v.level > MAX_LEVEL) why.push(`H.264 level ${v.level / 10} is above ${MAX_LEVEL / 10}`);
		}
		if (!OK_PIX_FMT.has(v.pixFmt)) why.push(`pixel format ${v.pixFmt}, needs 8-bit yuv420p`);
		if (v.height > MAX_HEIGHT || v.width > MAX_WIDTH) {
			why.push(`${v.width}x${v.height} is larger than ${MAX_WIDTH}x${MAX_HEIGHT}`);
		}
		if (v.fps > MAX_FPS + 0.5) why.push(`${Math.round(v.fps)} fps is above ${MAX_FPS}`);
	}
	if (info.audio && !OK_AUDIO.has(info.audio.codec)) {
		why.push(`audio is ${info.audio.codec.toUpperCase()}, needs AAC`);
	}
	return why.join('; ');
}

function describe(info: StreamInfo): string {
	const v = info.video;
	return [
		v ? `${v.codec.toUpperCase()} ${v.width}x${v.height} ${Math.round(v.fps)} fps` : 'no video',
		info.audio ? info.audio.codec.toUpperCase() : 'no audio'
	].join(' + ');
}

function buildArgs(src: string, dst: string, plan: ConversionPlan, threads: number): string[] {
	const args = ['-hide_banner', '-nostdin', '-y', '-i', src, '-map', '0:v:0?', '-map', '0:a:0?'];
	if (plan === 'full') {
		args.push(
			'-c:v',
			'libx264',
			'-preset',
			'medium',
			'-crf',
			'21',
			'-profile:v',
			'high',
			'-level:v',
			'4.2',
			'-pix_fmt',
			'yuv420p',
			// Fit into 1920x1080 keeping aspect ratio, never upscale, even dimensions
			'-vf',
			`scale=w='min(${MAX_WIDTH},iw)':h='min(${MAX_HEIGHT},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
			'-fpsmax',
			String(MAX_FPS),
			'-threads',
			String(threads),
			'-x264-params',
			`threads=${threads}`
		);
	} else {
		args.push('-c:v', 'copy');
	}
	args.push(
		'-c:a',
		'aac',
		'-b:a',
		'160k',
		'-ac',
		'2',
		'-movflags',
		'+faststart',
		'-progress',
		'pipe:1',
		'-nostats',
		'-loglevel',
		'error',
		dst
	);
	return args;
}

function removeTmp(id: string) {
	try {
		unlinkSync(join(DOWNLOAD_DIR, `${id}${TMP_SUFFIX}`));
	} catch {
		// may not exist
	}
}

function lowerPriority(pid: number | undefined) {
	if (!pid) return;
	try {
		setPriority(pid, 19);
	} catch {
		// not permitted / unsupported platform
	}
	// Best effort idle IO class (Linux only, util-linux)
	execFile('ionice', ['-c', '3', '-p', String(pid)], () => {});
}

function runFfmpeg(args: string[], onProgress: (outSec: number) => void) {
	return new Promise<void>((resolve, reject) => {
		const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
		currentProc = proc;
		lowerPriority(proc.pid);
		let stderr = '';
		proc.stdout.on('data', (chunk: Buffer) => {
			const m = chunk.toString().match(/out_time_us=(\d+)/g);
			if (m) onProgress(Number(m[m.length - 1].split('=')[1]) / 1e6);
		});
		proc.stderr.on('data', (chunk: Buffer) => {
			stderr = (stderr + chunk.toString()).slice(-2000);
		});
		proc.on('error', (err) => {
			currentProc = null;
			reject(err);
		});
		proc.on('close', (code, signal) => {
			currentProc = null;
			if (code === 0) resolve();
			else reject(new Error(signal ? `killed (${signal})` : stderr.trim() || `exit ${code}`));
		});
	});
}

/**
 * Probe a video and settle it right away if there is nothing to convert.
 * Returns null when it is settled or gone.
 */
async function checkVideo(
	id: string
): Promise<{ info: StreamInfo; plan: 'audio' | 'full' } | null> {
	const db = await getDb();
	const src = join(DOWNLOAD_DIR, `${id}.mp4`);
	if (!existsSync(src)) return null;
	const info = await probeStreams(src);

	// Look it up after probing: it may have been removed or skipped meanwhile
	const video = db.data.videos.find((v) => v.id === id);
	if (!video?.local || video.castStatus) return null;

	if (!info) {
		video.castStatus = 'failed';
		video.castError = 'ffprobe could not read the file';
		await db.write();
		recordActivity({
			type: 'conversion',
			status: 'failed',
			title: video.title,
			videoId: id,
			summary: 'The file could not be read, it may be damaged. Try downloading it again.'
		});
		return null;
	}

	const plan = planConversion(info);
	if (plan === 'none') {
		video.castStatus = 'ok';
		await db.write();
		recordActivity({
			type: 'conversion',
			status: 'done',
			title: video.title,
			videoId: id,
			summary: 'Already plays on Chromecast, nothing to convert.',
			facts: [['Format', describe(info)]],
			routine: true
		});
		return null;
	}
	return { info, plan };
}

/**
 * Check all unchecked videos before converting, which takes seconds instead of
 * hours, so the queue only holds videos that really need work. Quick audio
 * fixes go ahead of full re-encodes.
 */
async function checkLoop() {
	if (checking) return;
	checking = true;
	try {
		while (toCheck.length > 0) {
			const db = await getDb();
			if (db.data.settings.castConversion === false) {
				toCheck = [];
				break;
			}
			const id = toCheck[0];
			try {
				const checked = await checkVideo(id);
				// Dropped from the list while probing means cancelled
				if (checked && toCheck[0] === id && current?.id !== id && !queue.includes(id)) {
					waiting.set(id, {
						plan: checked.plan,
						reason: explainPlan(checked.info),
						size: statSync(join(DOWNLOAD_DIR, `${id}.mp4`)).size
					});
					const firstFull = queue.findIndex((q) => waiting.get(q)?.plan === 'full');
					if (checked.plan === 'audio' && firstFull >= 0) queue.splice(firstFull, 0, id);
					else queue.push(id);
				}
			} catch (e) {
				console.error(`[convert] ${id} check failed:`, e);
			}
			if (toCheck[0] === id) toCheck.shift();
			emitStatusThrottled();
		}
	} finally {
		checking = false;
		void emitStatus();
	}
	void loop();
}

async function convertOne(id: string) {
	const db = await getDb();
	const video = db.data.videos.find((v) => v.id === id);
	if (!video || !video.local || video.castStatus) return;

	const src = join(DOWNLOAD_DIR, `${id}.mp4`);
	const tmp = join(DOWNLOAD_DIR, `${id}${TMP_SUFFIX}`);
	if (!existsSync(src)) return;

	stopped.delete(id);
	const checked = await checkVideo(id);
	if (!checked) return;
	// Switched off or paused while checking
	if (db.data.settings.castConversion === false) return;
	if (db.data.settings.conversionPaused) {
		queue.unshift(id);
		return;
	}
	const { info, plan } = checked;

	const before = statSync(src);
	const threads = db.data.settings.conversionThreads || 2;
	const reason = explainPlan(info);
	current = {
		id,
		title: video.title,
		mode: plan,
		progress: 0,
		startedAt: new Date().toISOString(),
		reason,
		from: describe(info),
		speed: 0,
		etaSec: null
	};
	pausedMs = 0;
	pausedSince = 0;
	const activityId = startActivity({ type: 'conversion', title: video.title, videoId: id });
	const facts: [string, string][] = [
		['Why', reason],
		['Before', `${describe(info)}, ${formatBytes(before.size)}`]
	];
	void emitStatus();
	console.log(`[convert] ${id} start mode=${plan} (${info.video?.codec}/${info.audio?.codec})`);
	const t0 = performance.now();

	try {
		await runFfmpeg(buildArgs(src, tmp, plan, threads), (outSec) => {
			if (!current) return;
			const activeSec = (performance.now() - t0 - pausedMs) / 1000;
			current.speed = activeSec > 0 ? outSec / activeSec : 0;
			if (info.duration > 0) {
				current.progress = Math.min(99, Math.round((outSec / info.duration) * 100));
				current.etaSec =
					current.speed > 0 ? Math.max(0, info.duration - outSec) / current.speed : null;
			}
			emitStatusThrottled();
		});
	} catch (e) {
		removeTmp(id);
		current = null;
		// The history entry stays open and is marked as interrupted on next start
		if (shuttingDown) return;
		facts.push(['Ran for', formatSeconds((performance.now() - t0 - pausedMs) / 1000)]);
		const stopReason = stopped.get(id);
		if (stopReason) {
			// Cancelled on purpose (skipped / deleted / disabled) — not a failure
			stopped.delete(id);
			console.log(`[convert] ${id} stopped`);
			finishActivity(activityId, { status: 'cancelled', summary: stopReason, facts });
			return;
		}
		const msg = e instanceof Error ? e.message : String(e);
		console.error(`[convert] ${id} failed: ${msg}`);
		finishActivity(activityId, {
			status: 'failed',
			summary: 'ffmpeg stopped with an error. The original file is untouched.',
			facts,
			log: msg.split('\n').slice(-30)
		});
		const fresh = db.data.videos.find((v) => v.id === id);
		if (fresh) {
			fresh.castStatus = 'failed';
			fresh.castError = msg.slice(0, 500);
			await db.write();
		}
		return;
	}
	current = null;

	// Only swap in the result if the video is still wanted and the source was
	// not replaced (e.g. re-downloaded) while we were converting.
	const fresh = db.data.videos.find((v) => v.id === id);
	let unchanged = false;
	try {
		const now = statSync(src);
		unchanged = now.mtimeMs === before.mtimeMs && now.size === before.size;
	} catch {
		unchanged = false;
	}
	if (!fresh || !fresh.local || !unchanged) {
		removeTmp(id);
		console.log(`[convert] ${id} discarded (source changed or removed)`);
		finishActivity(activityId, {
			status: 'cancelled',
			summary: 'The video was removed or replaced during the conversion.',
			facts
		});
		return;
	}

	renameSync(tmp, src);
	fresh.castStatus = 'ok';
	delete fresh.castError;
	const out = await probeStreams(src);
	if (plan === 'full' && out?.video) {
		fresh.resolution = `${out.video.width}x${out.video.height}`;
	}
	await db.write();
	const sec = (performance.now() - t0 - pausedMs) / 1000;
	console.log(`[convert] ${id} done in ${sec.toFixed(0)}s`);
	const size = statSync(src).size;
	if (out) facts.push(['After', `${describe(out)}, ${formatBytes(size)}`]);
	facts.push(['Took', formatSeconds(sec)]);
	if (info.duration > 0) facts.push(['Speed', `${(info.duration / sec).toFixed(1)}x playback`]);
	finishActivity(activityId, {
		status: 'done',
		summary:
			plan === 'audio'
				? 'Audio converted, video left as it was.'
				: `Re-encoded for Chromecast, ${formatBytes(before.size)} to ${formatBytes(size)}.`,
		facts,
		diskDelta: size - before.size
	});
}

async function loop() {
	if (running) return;
	running = true;
	try {
		while (queue.length > 0) {
			const db = await getDb();
			if (db.data.settings.castConversion === false) {
				queue = [];
				break;
			}
			if (db.data.settings.conversionPaused) break;
			const id = queue.shift()!;
			try {
				await convertOne(id);
			} catch (e) {
				console.error(`[convert] ${id} unexpected error:`, e);
				current = null;
			}
			void emitStatus();
		}
	} finally {
		running = false;
		void emitStatus();
	}
}

/** Queue a single video (e.g. right after it was downloaded). */
export function enqueueConversion(id: string) {
	if (current?.id === id || queue.includes(id) || toCheck.includes(id)) return;
	toCheck.push(id);
	void checkLoop();
}

/** Queue every local video that has not been checked yet, newest first. */
export async function scanLibrary() {
	const db = await getDb();
	if (db.data.settings.castConversion === false) return;
	const pending = db.data.videos
		.filter((v) => v.local && !v.castStatus)
		.sort((a, b) => (b.downloaded_at || '').localeCompare(a.downloaded_at || ''));
	for (const v of pending) {
		if (current?.id !== v.id && !queue.includes(v.id) && !toCheck.includes(v.id)) {
			toCheck.push(v.id);
		}
	}
	void emitStatus();
	void checkLoop();
}

/** Stop and forget any conversion work for this video (call before deleting its file). */
export function cancelConversion(id: string, reason = 'The video was removed or replaced.') {
	toCheck = toCheck.filter((q) => q !== id);
	queue = queue.filter((q) => q !== id);
	if (current?.id === id) killCurrent(reason);
	removeTmp(id);
	void emitStatus();
}

function killCurrent(reason: string) {
	if (!current || !currentProc) return;
	stopped.set(current.id, reason);
	currentProc.kill('SIGTERM');
	// A suspended process only handles the signal once it runs again
	currentProc.kill('SIGCONT');
}

/** Suspend or continue all conversion work. Survives a restart. */
export async function setPaused(paused: boolean) {
	const db = await getDb();
	db.data.settings.conversionPaused = paused;
	if (current && currentProc) {
		if (paused && !pausedSince) {
			currentProc.kill('SIGSTOP');
			pausedSince = performance.now();
		} else if (!paused && pausedSince) {
			pausedMs += performance.now() - pausedSince;
			pausedSince = 0;
			currentProc.kill('SIGCONT');
		}
	}
	await db.write();
	void emitStatus();
	if (!paused) void loop();
}

/** Leave this video as it is, now and in future scans. */
export async function skipConversion(id: string) {
	const db = await getDb();
	const video = db.data.videos.find((v) => v.id === id);
	if (!video || video.castStatus) return;
	video.castStatus = 'skipped';
	const wasRunning = current?.id === id;
	cancelConversion(id, 'Skipped by you. The original file is untouched.');
	if (!wasRunning) {
		recordActivity({
			type: 'conversion',
			status: 'cancelled',
			title: video.title,
			videoId: id,
			summary: 'Skipped by you before it started.'
		});
	}
	await db.write();
	void emitStatus();
}

/** Move a waiting video to the front of the queue. */
export function convertNext(id: string) {
	if (!queue.includes(id)) return;
	queue = [id, ...queue.filter((q) => q !== id)];
	void emitStatus();
}

/** Try a failed or skipped video again. */
export async function retryConversion(id: string) {
	const db = await getDb();
	const video = db.data.videos.find((v) => v.id === id);
	if (!video?.local || video.castStatus === 'ok') return;
	delete video.castStatus;
	delete video.castError;
	await db.write();
	enqueueConversion(id);
}

/** Stop everything (used when the feature is switched off). */
export function stopAll() {
	toCheck = [];
	queue = [];
	killCurrent('Conversion was switched off in the settings.');
	void emitStatus();
}

/**
 * Forget the queue and check every video without a castStatus from scratch, for
 * when the rules for what needs converting have changed. The reason is shown in
 * the history for a conversion that gets interrupted by this.
 */
export async function recheckLibrary(reason: string) {
	toCheck = [];
	queue = [];
	waiting.clear();
	killCurrent(reason);
	// Wait for the old run to wind down, or its video would be left out
	while (running || checking) await new Promise((r) => setTimeout(r, 50));
	await scanLibrary();
}

/** Reset failed videos so they are tried again. */
export async function retryFailed() {
	const db = await getDb();
	let n = 0;
	for (const v of db.data.videos) {
		if (v.castStatus === 'failed') {
			delete v.castStatus;
			delete v.castError;
			n++;
		}
	}
	if (n > 0) await db.write();
	await scanLibrary();
	return n;
}

export async function getConversionStatus(): Promise<ConversionStatus> {
	const db = await getDb();
	const local = db.data.videos.filter((v) => v.local);
	const inQueue = new Set(queue);
	const isFull = (id: string) => inQueue.has(id) && waiting.get(id)?.plan === 'full';
	const fullCount = queue.filter(isFull).length;
	return {
		enabled: db.data.settings.castConversion !== false,
		paused: db.data.settings.conversionPaused === true,
		current: current ? { ...current } : null,
		checking: toCheck.length,
		queuedAudio: queue.length - fullCount,
		queuedFull: fullCount,
		queuedFullDurationSec: local.reduce((sum, v) => sum + (isFull(v.id) ? v.duration : 0), 0),
		queuedBytes: queue.reduce((sum, id) => sum + (waiting.get(id)?.size ?? 0), 0),
		failed: local.filter((v) => v.castStatus === 'failed').length,
		skipped: local.filter((v) => v.castStatus === 'skipped').length
	};
}

export async function getConversionLists(): Promise<ConversionLists> {
	const db = await getDb();
	const byId = new Map(db.data.videos.map((v) => [v.id, v]));
	const withStatus = (status: 'failed' | 'skipped'): ConversionVideo[] =>
		db.data.videos
			.filter((v) => v.local && v.castStatus === status)
			.map((v) => ({ id: v.id, title: v.title, duration: v.duration, error: v.castError }));
	return {
		queue: queue.map((id) => ({
			id,
			title: byId.get(id)?.title || id,
			duration: byId.get(id)?.duration ?? 0,
			...waiting.get(id)
		})),
		failed: withStatus('failed'),
		skipped: withStatus('skipped')
	};
}

async function emitStatus() {
	emit('conversion', await getConversionStatus());
}

// ffmpeg reports progress twice a second
let statusTimer: ReturnType<typeof setTimeout> | null = null;

function emitStatusThrottled() {
	statusTimer ??= setTimeout(() => {
		statusTimer = null;
		void emitStatus();
	}, 2000);
}

/** Called once on server start. */
export function initConversion() {
	if (initialized) return;
	initialized = true;
	// Remove temp outputs from a run that was interrupted by a restart/crash
	try {
		for (const f of readdirSync(DOWNLOAD_DIR)) {
			if (f.endsWith(TMP_SUFFIX)) {
				try {
					unlinkSync(join(DOWNLOAD_DIR, f));
				} catch {
					// ignore
				}
			}
		}
	} catch {
		// dir may not exist yet
	}
	// Don't leave an orphaned ffmpeg running after the server stops. adapter-node
	// emits 'sveltekit:shutdown' on graceful shutdown; 'exit' covers the rest.
	// The temp file is cleaned up on next start.
	const shutdown = () => {
		shuttingDown = true;
		stopAll();
	};
	process.once('sveltekit:shutdown', shutdown);
	process.once('exit', shutdown);
	// Give the server a moment to come up before starting heavy work
	setTimeout(() => void scanLibrary(), 30000).unref();
}
