import { json } from '@sveltejs/kit';
import { getDb } from '$lib/db';
import { removeVideoFiles } from '$lib/server/cleanup';

export async function DELETE({ params }) {
	if (!/^[a-zA-Z0-9_-]+$/.test(params.id)) {
		return json({ error: 'Invalid id' }, { status: 400 });
	}

	const db = await getDb();
	const video = db.data.videos.find((v) => v.id === params.id);
	if (!video) {
		return json({ error: 'Not found' }, { status: 404 });
	}

	// Remove the video file, keep thumbnail and db entry
	removeVideoFiles(video, 'You', 'Deleted by you.');

	video.local = false;
	await db.write();

	return json({ ok: true });
}
