import { json } from '@sveltejs/kit';
import { resumeYoutube } from '$lib/server/youtube';

/** Contact YouTube again before the hold is over. */
export function POST() {
	resumeYoutube();
	return json({ ok: true });
}
