import { json } from '@sveltejs/kit';
import { getDb } from '$lib/db';
import { isCastTarget } from '$lib/server/cast-targets';
import { recheckLibrary, scanLibrary, stopAutomatic } from '$lib/server/convert';

export async function GET() {
	const db = await getDb();
	return json(db.data.settings);
}

export async function PATCH({ request }) {
	const db = await getDb();
	const body = await request.json();

	if (typeof body.keepUnwatched === 'number' && body.keepUnwatched >= 0) {
		db.data.settings.keepUnwatched = body.keepUnwatched;
	}
	if (typeof body.keepWatched === 'number' && body.keepWatched >= 0) {
		db.data.settings.keepWatched = body.keepWatched;
	}
	if (typeof body.maxResolution === 'number' && body.maxResolution > 0) {
		db.data.settings.maxResolution = body.maxResolution;
	}
	if (body.defaultView === 'grid' || body.defaultView === 'list') {
		db.data.settings.defaultView = body.defaultView;
	}
	if (typeof body.castConversion === 'boolean') {
		db.data.settings.castConversion = body.castConversion;
	}
	const targetChanged =
		isCastTarget(body.castTarget) && body.castTarget !== db.data.settings.castTarget;
	if (targetChanged) db.data.settings.castTarget = body.castTarget;
	if (
		typeof body.conversionThreads === 'number' &&
		Number.isInteger(body.conversionThreads) &&
		body.conversionThreads >= 1 &&
		body.conversionThreads <= 16
	) {
		db.data.settings.conversionThreads = body.conversionThreads;
	}

	await db.write();

	if (targetChanged) {
		await recheckLibrary('The Chromecast model was changed, all videos are checked again.');
	} else if (body.castConversion === true) await scanLibrary();
	if (body.castConversion === false) await stopAutomatic();

	return json(db.data.settings);
}
