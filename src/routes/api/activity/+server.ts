import { json } from '@sveltejs/kit';
import { getActivity } from '$lib/server/activity';
import type { ActivityType } from '$lib/job-types';

export function GET({ url }) {
	const limit = parseInt(url.searchParams.get('limit') ?? '') || 50;
	return json(
		getActivity({
			type: (url.searchParams.get('type') || undefined) as ActivityType | undefined,
			routine: url.searchParams.get('routine') === '1',
			before: url.searchParams.get('before') ?? undefined,
			limit: Math.min(Math.max(limit, 1), 200)
		})
	);
}
