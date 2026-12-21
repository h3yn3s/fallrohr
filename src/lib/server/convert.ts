// Background conversion of downloaded videos into a Chromecast-safe format.
//
// Output is the same for every cast target: MP4 container, H.264 High profile,
// 8-bit yuv420p, <=1080p, <=60fps, AAC-LC audio. Which files need converting
// depends on the selected target, see cast-targets.ts.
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
import { getDb, DOWNLOAD_DIR, type CastTarget } from '$lib/db';
import { isAudioCastable, isVideoCastable, type VideoStream } from '$lib/server/cast-targets';

const TMP_SUFFIX = '.cast.tmp.mp4';
const MAX_HEIGHT = 1080;
const MAX_WIDTH = 1920;
const MAX_FPS = 60;

export interface StreamInfo {
	video?: VideoStream;
	audio?: { codec: string };
	duration: number;
}

export type ConversionPlan = 'none' | 'audio' | 'full';

export interface ConversionStatus {
	enabled: boolean;
	current: { id: string; title: string; mode: ConversionPlan; progress: number } | null;
	queued: number;
	failed: number;
}

let queue: string[] = [];
let current: ConversionStatus['current'] = null;
let currentProc: ChildProcess | null = null;
let running = false;
let initialized = false;
// Ids whose ffmpeg was killed on purpose, so the exit isn't recorded as a failure
const stopped = new Set<string>();
let shuttingDown = false;
// Set while the running video finishes stopping after a target change
let recheckPending = false;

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

export function planConversion(info: StreamInfo, target: CastTarget): ConversionPlan {
	if (info.video && !isVideoCastable(info.video, target)) return 'full';
	if (info.audio && !isAudioCastable(info.audio.codec)) return 'audio';
	return 'none';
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

function runFfmpeg(args: string[], duration: number, onProgress: (p: number) => void) {
	return new Promise<void>((resolve, reject) => {
		const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
		currentProc = proc;
		lowerPriority(proc.pid);
		let stderr = '';
		proc.stdout.on('data', (chunk: Buffer) => {
			const m = chunk.toString().match(/out_time_us=(\d+)/g);
			if (m && duration > 0) {
				const us = Number(m[m.length - 1].split('=')[1]);
				onProgress(Math.min(99, Math.round((us / 1e6 / duration) * 100)));
			}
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

async function convertOne(id: string) {
	const db = await getDb();
	const video = db.data.videos.find((v) => v.id === id);
	if (!video || !video.local || video.castStatus) return;

	const src = join(DOWNLOAD_DIR, `${id}.mp4`);
	const tmp = join(DOWNLOAD_DIR, `${id}${TMP_SUFFIX}`);
	if (!existsSync(src)) return;

	const info = await probeStreams(src);
	if (recheckPending) return;
	if (!info) {
		video.castStatus = 'failed';
		video.castError = 'ffprobe could not read the file';
		await db.write();
		return;
	}

	const plan = planConversion(info, db.data.settings.castTarget);
	if (plan === 'none') {
		video.castStatus = 'ok';
		await db.write();
		return;
	}

	const before = statSync(src);
	const threads = db.data.settings.conversionThreads || 2;
	current = { id, title: video.title, mode: plan, progress: 0 };
	console.log(`[convert] ${id} start mode=${plan} (${info.video?.codec}/${info.audio?.codec})`);
	const t0 = performance.now();

	try {
		await runFfmpeg(buildArgs(src, tmp, plan, threads), info.duration, (p) => {
			if (current) current.progress = p;
		});
	} catch (e) {
		removeTmp(id);
		current = null;
		if (stopped.has(id)) {
			// Cancelled on purpose (deleted / disabled / shutdown) — not a failure
			stopped.delete(id);
			console.log(`[convert] ${id} stopped`);
			return;
		}
		if (shuttingDown) return;
		const msg = e instanceof Error ? e.message : String(e);
		console.error(`[convert] ${id} failed: ${msg}`);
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
		return;
	}

	renameSync(tmp, src);
	fresh.castStatus = 'ok';
	delete fresh.castError;
	if (plan === 'full' && info.video) {
		const out = await probeStreams(src);
		if (out?.video) fresh.resolution = `${out.video.width}x${out.video.height}`;
	}
	await db.write();
	const sec = ((performance.now() - t0) / 1000).toFixed(0);
	console.log(`[convert] ${id} done in ${sec}s`);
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
			const id = queue.shift()!;
			try {
				await convertOne(id);
			} catch (e) {
				console.error(`[convert] ${id} unexpected error:`, e);
				current = null;
			}
		}
	} finally {
		running = false;
		if (recheckPending && !shuttingDown) void recheckLibrary();
	}
}

/** Queue a single video (e.g. right after it was downloaded). */
export function enqueueConversion(id: string) {
	if (current?.id === id || queue.includes(id)) return;
	queue.push(id);
	void loop();
}

/** Queue every local video that has not been checked yet, newest first. */
export async function scanLibrary() {
	const db = await getDb();
	if (db.data.settings.castConversion === false) return;
	const pending = db.data.videos
		.filter((v) => v.local && !v.castStatus)
		.sort((a, b) => (b.downloaded_at || '').localeCompare(a.downloaded_at || ''));
	for (const v of pending) {
		if (current?.id !== v.id && !queue.includes(v.id)) queue.push(v.id);
	}
	void loop();
}

/** Stop and forget any conversion work for this video (call before deleting its file). */
export function cancelConversion(id: string) {
	queue = queue.filter((q) => q !== id);
	if (current?.id === id && currentProc) {
		stopped.add(id);
		currentProc.kill('SIGTERM');
	}
	removeTmp(id);
}

/** Stop everything (used when the feature is switched off). */
export function stopAll() {
	queue = [];
	if (current && currentProc) {
		stopped.add(current.id);
		currentProc.kill('SIGTERM');
	}
}

/**
 * Forget all earlier results and check every video again. Used when the cast
 * target changes, because castStatus only holds for the target it was set for.
 */
export async function recheckLibrary() {
	if (running) {
		// Let the current video stop first, or it would record a result for the
		// old target. loop() calls this again once it is done.
		recheckPending = true;
		stopAll();
		return;
	}
	recheckPending = false;
	const db = await getDb();
	for (const v of db.data.videos) {
		delete v.castStatus;
		delete v.castError;
	}
	await db.write();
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
	return {
		enabled: db.data.settings.castConversion !== false,
		current: current ? { ...current } : null,
		queued: queue.length,
		failed: db.data.videos.filter((v) => v.local && v.castStatus === 'failed').length
	};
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
