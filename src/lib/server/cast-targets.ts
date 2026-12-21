// What the selected Chromecast can play, and what to download for it.
//
// 'standard': H.264 up to 1080p60, the format every newer Cast device plays.
// 'ultra':    Chromecast Ultra, which also decodes VP9 and HEVC up to 4K60.
//             It has no AV1 decoder.
//
// Audio is AAC or MP3 for both. The Ultra decodes Opus too, but Cast only
// documents it for WebM/Ogg and our files are MP4. Fixing audio is cheap and
// keeps the video stream as it is.

import type { CastTarget } from '$lib/db';

export interface VideoStream {
	codec: string;
	profile: string;
	pixFmt: string;
	level: number;
	width: number;
	height: number;
	fps: number;
}

const MAX_FPS = 60;
// H.264 level 4.2 = 1080p60
const MAX_H264_LEVEL = 42;
// ffprobe reports HEVC levels times 30, so 153 = level 5.1 = 4K60
const MAX_HEVC_LEVEL = 153;
const OK_AUDIO = new Set(['aac', 'mp3']);
const H264_PIX_FMTS = new Set(['yuv420p', 'yuvj420p']);
const H264_PROFILES = new Set(['constrained baseline', 'baseline', 'main', 'high']);
const HEVC_PROFILES = new Set(['main', 'main 10']);
const VP9_PROFILES = new Set(['profile 0', 'profile 2']);
const UHD_PIX_FMTS = new Set(['yuv420p', 'yuvj420p', 'yuv420p10le']);

export function isCastTarget(value: unknown): value is CastTarget {
	return value === 'standard' || value === 'ultra';
}

/** Size check that ignores orientation, so portrait video isn't shrunk for nothing. */
function fits(v: VideoStream, long: number, short: number): boolean {
	return Math.max(v.width, v.height) <= long && Math.min(v.width, v.height) <= short;
}

/** What keeps the target from playing this video stream, in words. Empty = it plays. */
export function videoIssues(v: VideoStream, target: CastTarget): string[] {
	const ultra = target === 'ultra';
	const codec = v.codec.toUpperCase();
	if (v.codec !== 'h264' && !(ultra && (v.codec === 'hevc' || v.codec === 'vp9'))) {
		return [`video is ${codec}, needs ${ultra ? 'H.264, HEVC or VP9' : 'H.264'}`];
	}

	const issues: string[] = [];
	if (v.fps > MAX_FPS + 0.5) issues.push(`${Math.round(v.fps)} fps is above ${MAX_FPS}`);

	const h264 = v.codec === 'h264';
	const sizeOk = h264
		? ultra
			? fits(v, 1920, 1080)
			: v.width <= 1920 && v.height <= 1080
		: fits(v, 3840, 2160);
	if (!sizeOk) {
		issues.push(`${v.width}x${v.height} is too large for ${codec}, limit ${h264 ? '1080p' : '4K'}`);
	}

	const profiles = h264 ? H264_PROFILES : v.codec === 'hevc' ? HEVC_PROFILES : VP9_PROFILES;
	if (!profiles.has(v.profile)) issues.push(`${codec} profile "${v.profile}" not supported`);
	if (!(h264 ? H264_PIX_FMTS : UHD_PIX_FMTS).has(v.pixFmt)) {
		issues.push(`pixel format ${v.pixFmt} not supported`);
	}

	if (h264 && v.level > MAX_H264_LEVEL) {
		issues.push(`H.264 level ${v.level / 10} is above ${MAX_H264_LEVEL / 10}`);
	}
	// VP9 in MP4 often carries no level, size and frame rate already bound it to 5.1
	if (v.codec === 'hevc' && v.level > MAX_HEVC_LEVEL) {
		issues.push(`HEVC level ${v.level / 30} is above ${MAX_HEVC_LEVEL / 30}`);
	}
	return issues;
}

export function audioIssues(codec: string): string[] {
	return OK_AUDIO.has(codec) ? [] : [`audio is ${codec.toUpperCase()}, needs AAC`];
}

export function isVideoCastable(v: VideoStream, target: CastTarget): boolean {
	return videoIssues(v, target).length === 0;
}

export function isAudioCastable(codec: string): boolean {
	return audioIssues(codec).length === 0;
}

/**
 * yt-dlp format arguments for the target, or for "best quality, any codec" when
 * target is null (conversion switched off).
 */
export function downloadFormatArgs(
	maxResolution: number,
	target: CastTarget | null
): { maxRes: number; args: string[] } {
	const pick = (h: number) => `bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`;
	if (!target) return { maxRes: maxResolution, args: ['-f', pick(maxResolution)] };

	const maxRes = Math.min(maxResolution, target === 'ultra' ? 2160 : 1080);
	// Above 1080p only VP9 and HEVC play, so take those or fall back to 1080p
	// instead of fetching something that has to be re-encoded and shrunk.
	const uhd =
		maxRes > 1080
			? `bestvideo[height<=${maxRes}][height>1080][vcodec~='^(vp0?9|hev1|hvc1|hevc|h265)']+bestaudio/`
			: '';
	return {
		maxRes,
		// At equal resolution this ranks H.264 first and AV1 last
		args: ['-f', uhd + pick(Math.min(maxRes, 1080)), '-S', `res:${maxRes},vcodec:h264,acodec:aac`]
	};
}
