import { getDb } from '$lib/db';
import { error } from '@sveltejs/kit';
import { authEnabled, signMediaPath } from '$lib/server/auth';

// Vidstack custom elements upgrade themselves on connectedCallback, which
// collides with Svelte hydration after a full page reload. Skipping SSR for
// this page avoids the hydration race entirely.
export const ssr = false;

export async function load({ params }) {
	const db = await getDb();
	const video = db.data.videos.find((v) => v.id === params.id);
	if (!video) return error(404, 'Video not found');
	if (!video.seen) {
		video.seen = true;
		await db.write();
	}
	// Apps opened via "Open with…" don't share the browser's login cookie
	const streamToken = authEnabled ? signMediaPath(`/api/media/${video.id}.mp4`) : null;
	return { video, streamToken };
}
