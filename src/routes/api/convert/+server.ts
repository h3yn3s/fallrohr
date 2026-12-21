import { json } from '@sveltejs/kit';
import {
	convertNext,
	getConversionLists,
	getConversionStatus,
	retryConversion,
	retryFailed,
	setPaused,
	skipConversion
} from '$lib/server/convert';

export async function GET() {
	return json({ status: await getConversionStatus(), ...(await getConversionLists()) });
}

export async function POST({ request }) {
	const { action, id } = await request.json();

	if (action === 'pause' || action === 'resume') {
		await setPaused(action === 'pause');
	} else if (action === 'retry-failed') {
		await retryFailed();
	} else if (typeof id === 'string' && action === 'retry') {
		await retryConversion(id);
	} else if (typeof id === 'string' && action === 'skip') {
		await skipConversion(id);
	} else if (typeof id === 'string' && action === 'next') {
		convertNext(id);
	} else {
		return json({ error: 'Unknown action' }, { status: 400 });
	}
	return json({ ok: true });
}
