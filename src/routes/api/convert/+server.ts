import { json } from '@sveltejs/kit';
import { getConversionStatus, retryFailed } from '$lib/server/convert';

export async function GET() {
	return json(await getConversionStatus());
}

// Retry all videos whose conversion failed
export async function POST() {
	const retried = await retryFailed();
	return json({ retried, status: await getConversionStatus() });
}
