import { json } from '@sveltejs/kit';
import { statSync, unlinkSync } from 'fs';
import { join } from 'path';
import { getDb, DOWNLOAD_DIR } from '$lib/db';
import { recordActivity } from '$lib/server/activity';
import { formatBytes } from '$lib/format';

export async function PATCH({ params, request }) {
	const db = await getDb();
	const sub = db.data.subscriptions.find((s) => s.channelId === params.channelId);
	if (!sub) {
		return json({ error: 'Not found' }, { status: 404 });
	}

	const body = await request.json();
	if (typeof body.autoDownload === 'boolean') {
		sub.autoDownload = body.autoDownload;
	}

	await db.write();
	return json(sub);
}

export async function DELETE({ params }) {
	const db = await getDb();
	const sub = db.data.subscriptions.find((s) => s.channelId === params.channelId);
	if (!sub) {
		return json({ error: 'Not found' }, { status: 404 });
	}

	// Remove local files for videos from this channel
	const channelVideos = db.data.videos.filter((v) => v.uploader === sub.channelName);
	let freed = 0;
	for (const video of channelVideos) {
		for (const ext of ['.mp4', '.jpg']) {
			try {
				const path = join(DOWNLOAD_DIR, `${video.id}${ext}`);
				const size = statSync(path).size;
				unlinkSync(path);
				freed += size;
			} catch {
				// file may not exist
			}
		}
	}

	// Remove videos, feed items, and subscription from db
	db.data.videos = db.data.videos.filter((v) => v.uploader !== sub.channelName);
	db.data.feedItems = db.data.feedItems.filter((f) => f.channelId !== params.channelId);
	db.data.subscriptions = db.data.subscriptions.filter((s) => s.channelId !== params.channelId);
	await db.write();

	recordActivity({
		type: 'cleanup',
		status: 'done',
		title: `Channel ${sub.channelName}`,
		source: 'You',
		summary: `You removed the channel, including ${channelVideos.length} videos.`,
		facts: [
			...channelVideos
				.filter((v) => v.local)
				.map((v): [string, string] => ['Deleted', v.title || v.id]),
			['Freed', formatBytes(freed)]
		],
		diskDelta: -freed
	});

	return json({ ok: true });
}
