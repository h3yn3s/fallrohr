import { json } from '@sveltejs/kit';
import { authEnabled, signMediaPath } from '$lib/server/auth';

/** Path of a video file that works outside the browser, where the login cookie is missing. */
export function GET({ params }) {
	if (!/^[a-zA-Z0-9_-]+$/.test(params.id)) {
		return json({ error: 'Invalid id' }, { status: 400 });
	}
	const path = `/api/media/${params.id}.mp4`;
	return json({
		path: authEnabled ? `${path}?t=${encodeURIComponent(signMediaPath(path))}` : path
	});
}
