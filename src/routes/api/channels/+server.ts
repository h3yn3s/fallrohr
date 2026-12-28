import { json } from '@sveltejs/kit';
import { spawn } from 'child_process';
import { isEmptyChannel } from '$lib/channel-types';
import { getDb } from '$lib/db';
import { recordActivity } from '$lib/server/activity';
import { ensureChannel, feedUrlFor, subscribeTo } from '$lib/server/channels';
import { fetchAllFeeds, forgetFeed } from '$lib/server/feeds';
import {
	findBlock,
	getYoutubeBlock,
	isYoutubeUrl,
	reportBlock,
	requestArgs,
	startPause
} from '$lib/server/youtube';

const BLOCKED_MESSAGE =
	'YouTube is blocking requests right now. Try again once the hold shown in the Jobs window is over.';
const NO_FEED_MESSAGE =
	'This channel has no RSS feed, so it cannot be subscribed to. You can still add its videos one by one.';

export async function GET() {
	const db = await getDb();
	return json(db.data.channels);
}

/** Use yt-dlp to find the channel behind a channel or video URL. */
function lookUpChannel(url: string): Promise<{ channelId: string; channelName: string }> {
	return new Promise((resolve, reject) => {
		const proc = spawn('yt-dlp', [
			'--print',
			'channel_id',
			'--print',
			'channel',
			'--playlist-items',
			'1',
			...requestArgs(url),
			'--',
			url
		]);

		const timeout = setTimeout(() => {
			proc.kill('SIGTERM');
			reject(new Error('Timed out resolving channel'));
		}, 30000);

		let out = '';
		proc.stdout.on('data', (chunk: Buffer) => {
			out += chunk.toString();
		});

		let err = '';
		proc.stderr.on('data', (chunk: Buffer) => {
			err += chunk.toString();
		});

		proc.on('error', (e) => {
			clearTimeout(timeout);
			reject(e);
		});

		proc.on('close', (code) => {
			clearTimeout(timeout);
			startPause();
			if (code !== 0) return reject(new Error(err || 'yt-dlp failed'));
			const lines = out.trim().split('\n');
			resolve({ channelId: lines[0], channelName: lines[1] });
		});
	});
}

/** Subscribe to the channel behind a URL. */
export async function POST({ request }) {
	const { url } = await request.json();
	if (typeof url !== 'string' || !url) {
		return json({ error: 'Missing url' }, { status: 400 });
	}

	try {
		const parsed = new URL(url);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			return json({ error: 'Only http/https URLs allowed' }, { status: 400 });
		}
	} catch {
		return json({ error: 'Invalid URL' }, { status: 400 });
	}

	if (!isYoutubeUrl(url)) return json({ error: NO_FEED_MESSAGE }, { status: 400 });
	if (getYoutubeBlock()) return json({ error: BLOCKED_MESSAGE }, { status: 503 });

	let info: Awaited<ReturnType<typeof lookUpChannel>>;
	try {
		info = await lookUpChannel(url);
	} catch (e) {
		const message = e instanceof Error ? e.message : String(e);
		const reason = findBlock(message.split('\n'));
		if (reason) {
			reportBlock(reason);
			return json({ error: BLOCKED_MESSAGE }, { status: 503 });
		}
		console.error('[channels] lookup failed:', message);
		return json({ error: 'No channel was found at this URL.' }, { status: 502 });
	}
	if (!feedUrlFor(info.channelId)) return json({ error: NO_FEED_MESSAGE }, { status: 400 });

	const db = await getDb();
	const channel = ensureChannel(db.data, info.channelId, info.channelName);
	if (channel.subscribedAt) {
		return json({ error: `Already subscribed to ${channel.channelName}` }, { status: 409 });
	}
	subscribeTo(channel);
	forgetFeed(channel.channelId);
	// Saves the channel too
	await fetchAllFeeds([channel]);

	return json(channel, { status: 201 });
}

/**
 * Remove those of the given channels that are empty. Ones that got a subscription
 * or a download in the meantime stay. Video entries stay too, they hold the watch history.
 */
export async function DELETE({ request }) {
	const { channelIds } = await request.json();
	if (!Array.isArray(channelIds)) return json({ error: 'Missing channelIds' }, { status: 400 });

	const db = await getDb();
	const removed = db.data.channels.filter(
		(c) =>
			channelIds.includes(c.channelId) &&
			isEmptyChannel({
				subscribedAt: c.subscribedAt,
				downloadedCount: db.data.videos.filter((v) => v.local && v.channelId === c.channelId).length
			})
	);
	if (removed.length > 0) {
		const ids = new Set(removed.map((c) => c.channelId));
		db.data.channels = db.data.channels.filter((c) => !ids.has(c.channelId));
		db.data.feedItems = db.data.feedItems.filter((f) => !ids.has(f.channelId));
		await db.write();
		recordActivity({
			type: 'cleanup',
			status: 'done',
			title: `${removed.length} empty ${removed.length === 1 ? 'channel' : 'channels'}`,
			source: 'You',
			summary: 'You removed channels without a subscription or downloaded videos.',
			facts: removed.map((c): [string, string] => ['Removed', c.channelName])
		});
	}
	return json({ removed: removed.length });
}
