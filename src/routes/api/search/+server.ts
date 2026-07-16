import { json } from '@sveltejs/kit';
import { search } from '$lib/server/search';

export async function GET({ url }) {
	const q = url.searchParams.get('q')?.trim() ?? '';
	if (q.length < 2) {
		return json({ channels: [], videos: [] });
	}
	return json(await search(q));
}
