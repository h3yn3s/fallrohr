import { json } from '@sveltejs/kit';
import { statSync, unlinkSync } from 'fs';
import { join } from 'path';
import { getDb, DOWNLOAD_DIR } from '$lib/db';
import { recordActivity } from '$lib/server/activity';
import { findChannel, subscribeTo, unsubscribeFrom } from '$lib/server/channels';
import { cancelConversion } from '$lib/server/convert';
import { fetchAllFeeds, forgetFeed } from '$lib/server/feeds';
import { formatBytes } from '$lib/format';

/** How much removing the channel would delete */
export async function GET({ params }) {
	const db = await getDb();
	const channel = findChannel(db.data, params.channelId);
	if (!channel) return json({ error: 'Not found' }, { status: 404 });

	const local = db.data.videos.filter((v) => v.local && v.channelId === channel.channelId);
	let bytes = 0;
	for (const video of local) {
		try {
			bytes += statSync(join(DOWNLOAD_DIR, `${video.id}.mp4`)).size;
		} catch {
			// file may not exist
		}
	}
	return json({ videos: local.length, bytes });
}

export async function PATCH({ params, request }) {
	const db = await getDb();
	const channel = findChannel(db.data, params.channelId);
	if (!channel) return json({ error: 'Not found' }, { status: 404 });

	const body = await request.json();

	if (body.subscribed === true && !channel.subscribedAt) {
		if (!channel.feedUrl) return json({ error: 'This channel has no RSS feed' }, { status: 400 });
		subscribeTo(channel);
		forgetFeed(channel.channelId);
		await fetchAllFeeds([channel]);
	} else if (body.subscribed === false) {
		unsubscribeFrom(channel);
	}

	if (typeof body.autoDownload === 'boolean' && channel.subscribedAt) {
		channel.autoDownload = body.autoDownload;
	}

	// null goes back to the default from the settings
	for (const key of ['keepUnwatched', 'keepWatched'] as const) {
		const value = body[key];
		if (value === null) delete channel[key];
		else if (Number.isInteger(value) && value >= 0) channel[key] = value;
	}

	await db.write();
	return json(channel);
}

export async function DELETE({ params }) {
	const db = await getDb();
	const channel = findChannel(db.data, params.channelId);
	if (!channel) return json({ error: 'Not found' }, { status: 404 });

	const { channelId, channelName } = channel;
	const channelVideos = db.data.videos.filter((v) => v.channelId === channelId);
	let freed = 0;
	for (const video of channelVideos) {
		cancelConversion(video.id);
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

	db.data.videos = db.data.videos.filter((v) => v.channelId !== channelId);
	db.data.feedItems = db.data.feedItems.filter((f) => f.channelId !== channelId);
	db.data.channels = db.data.channels.filter((c) => c.channelId !== channelId);
	await db.write();

	recordActivity({
		type: 'cleanup',
		status: 'done',
		title: `Channel ${channelName}`,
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
