import { readdirSync, statSync, unlinkSync } from 'fs';
import { join } from 'path';
import { getDb, DOWNLOAD_DIR, type VideoMeta } from '$lib/db';
import { cancelConversion } from '$lib/server/convert';
import { recordActivity } from '$lib/server/activity';
import { formatBytes } from '$lib/format';

/**
 * Remove a video's local media file and note it in the history. Keeps the .jpg
 * thumbnail and db entry.
 */
export function removeVideoFiles(video: VideoMeta, source: string, reason: string) {
	cancelConversion(video.id);
	const path = join(DOWNLOAD_DIR, `${video.id}.mp4`);
	let freed = 0;
	try {
		freed = statSync(path).size;
		unlinkSync(path);
	} catch {
		// file may not exist
	}
	recordActivity({
		type: 'cleanup',
		status: 'done',
		title: video.title || video.id,
		videoId: video.id,
		source,
		summary: reason,
		facts: [
			['Channel', video.uploader || 'Unknown'],
			['Downloaded', video.downloaded_at],
			['Freed', formatBytes(freed)]
		],
		diskDelta: -freed
	});
}

/** One-time cleanup: audio-only .m4a files are no longer produced or served. */
export function removeLegacyAudioFiles() {
	let removed = 0;
	let freed = 0;
	try {
		for (const f of readdirSync(DOWNLOAD_DIR)) {
			if (f.endsWith('.m4a')) {
				try {
					const size = statSync(join(DOWNLOAD_DIR, f)).size;
					unlinkSync(join(DOWNLOAD_DIR, f));
					removed++;
					freed += size;
				} catch {
					// ignore
				}
			}
		}
	} catch {
		// dir may not exist
	}
	if (removed > 0) {
		recordActivity({
			type: 'system',
			status: 'done',
			title: `Removed ${removed} old audio files`,
			summary: `M4A files are no longer used. ${formatBytes(freed)} freed.`,
			diskDelta: -freed
		});
	}
}

/** Apply the keep limits. `trigger` says in the history what caused the run. */
export async function runCleanup(trigger: string) {
	const db = await getDb();
	const { keepUnwatched, keepWatched } = db.data.settings;

	// Only consider videos that are still local
	const localVideos = db.data.videos.filter((v) => v.local);

	// Group by uploader (channel)
	const byChannel: Record<string, VideoMeta[]> = {};
	for (const video of localVideos) {
		const ch = video.uploader || 'Unknown';
		if (!byChannel[ch]) byChannel[ch] = [];
		byChannel[ch].push(video);
	}

	let cleaned = 0;

	for (const [channel, videos] of Object.entries(byChannel)) {
		const watched = videos
			.filter((v) => v.duration > 0 && (v.watch_progress / v.duration) * 100 > 95)
			.sort((a, b) => new Date(b.downloaded_at).getTime() - new Date(a.downloaded_at).getTime());

		const unwatched = videos
			.filter((v) => !v.duration || (v.watch_progress / v.duration) * 100 <= 95)
			.sort((a, b) => new Date(b.downloaded_at).getTime() - new Date(a.downloaded_at).getTime());

		// Soft-delete oldest watched beyond keepWatched
		if (watched.length > keepWatched) {
			for (const v of watched.slice(keepWatched)) {
				removeVideoFiles(
					v,
					`Auto-cleanup (${trigger})`,
					`Watched. Only the ${keepWatched} newest watched videos of ${channel} are kept.`
				);
				v.local = false;
				cleaned++;
			}
		}

		// Soft-delete oldest unwatched beyond keepUnwatched
		if (unwatched.length > keepUnwatched) {
			for (const v of unwatched.slice(keepUnwatched)) {
				removeVideoFiles(
					v,
					`Auto-cleanup (${trigger})`,
					`Not watched yet. Only the ${keepUnwatched} newest unwatched videos of ${channel} are kept.`
				);
				v.local = false;
				cleaned++;
			}
		}
	}

	if (cleaned > 0) {
		await db.write();
	}
}
