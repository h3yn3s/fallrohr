import { json } from '@sveltejs/kit';
import { execFileSync } from 'child_process';
import { recordActivity } from '$lib/server/activity';

export async function POST({ request }) {
	const { channel } = await request.json();
	const args = channel === 'nightly' ? ['--update-to', 'nightly'] : ['-U'];

	try {
		const output = execFileSync('yt-dlp', args, { timeout: 60000 }).toString().trim();
		recordActivity({
			type: 'system',
			status: 'done',
			title: 'yt-dlp update',
			source: 'You',
			summary: output.split('\n').pop()
		});
		return json({ ok: true, output });
	} catch (e: unknown) {
		const msg = e instanceof Error ? e.message : 'Unknown error';
		recordActivity({
			type: 'system',
			status: 'failed',
			title: 'yt-dlp update',
			source: 'You',
			summary: msg.slice(0, 500)
		});
		return json({ ok: false, output: msg }, { status: 500 });
	}
}
