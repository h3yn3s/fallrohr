import { readdirSync, statSync, unlinkSync } from 'fs';
import { join } from 'path';
import { getDb, isWatched, DOWNLOAD_DIR, type VideoMeta } from '$lib/db';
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

/**
 * Apply the keep limits to channels with auto-download. Videos of other channels
 * were picked by hand and stay. `trigger` says in the history what caused the run.
 */
export async function runCleanup(trigger: string) {
	const db = await getDb();
	const { settings } = db.data;
	let cleaned = 0;

	for (const channel of db.data.channels) {
		if (!channel.subscribedAt || !channel.autoDownload) continue;
		const keepUnwatched = channel.keepUnwatched ?? settings.keepUnwatched;
		const keepWatched = channel.keepWatched ?? settings.keepWatched;
		const videos = db.data.videos.filter((v) => v.local && v.channelId === channel.channelId);

		const watched = videos
			.filter(isWatched)
			.sort((a, b) => new Date(b.downloaded_at).getTime() - new Date(a.downloaded_at).getTime());

		const unwatched = videos
			.filter((v) => !isWatched(v))
			.sort((a, b) => new Date(b.downloaded_at).getTime() - new Date(a.downloaded_at).getTime());

		// Soft-delete oldest watched beyond keepWatched
		if (watched.length > keepWatched) {
			for (const v of watched.slice(keepWatched)) {
				removeVideoFiles(
					v,
					`Auto-cleanup (${trigger})`,
					`Watched. Only the ${keepWatched} newest watched videos of ${channel.channelName} are kept.`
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
					`Not watched yet. Only the ${keepUnwatched} newest unwatched videos of ${channel.channelName} are kept.`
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
