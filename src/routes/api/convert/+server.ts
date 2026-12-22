import { json } from '@sveltejs/kit';
import {
	convertNext,
	getConversionLists,
	getConversionStatus,
	getVideoConversion,
	requestConversion,
	retryFailed,
	setPaused,
	skipConversion
} from '$lib/server/convert';

export async function GET({ url }) {
	const id = url.searchParams.get('id');
	if (id) return json(await getVideoConversion(id));
	return json({ status: await getConversionStatus(), ...(await getConversionLists()) });
}

export async function POST({ request }) {
	const { action, id } = await request.json();

	if (action === 'pause' || action === 'resume') {
		await setPaused(action === 'pause');
	} else if (action === 'retry-failed') {
		await retryFailed();
	} else if (typeof id === 'string' && action === 'convert') {
		await requestConversion(id);
	} else if (typeof id === 'string' && action === 'skip') {
		await skipConversion(id);
	} else if (typeof id === 'string' && action === 'next') {
		convertNext(id);
	} else {
		return json({ error: 'Unknown action' }, { status: 400 });
	}
	return json({ ok: true });
}
