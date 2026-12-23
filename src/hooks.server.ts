import { building } from '$app/environment';
import { initActivity } from '$lib/server/activity';
import { startCron } from '$lib/server/cron';
import { initConversion } from '$lib/server/convert';
import { removeLegacyAudioFiles } from '$lib/server/cleanup';
import { authEnabled, validateSession, verifyMediaToken } from '$lib/server/auth';
import { initYoutube } from '$lib/server/youtube';
import { redirect, json, type Handle, type ServerInit } from '@sveltejs/kit';

declare const __APP_VERSION__: string;

if (!building) {
	initActivity(__APP_VERSION__);
	startCron();
	removeLegacyAudioFiles();
	initConversion();
}

// Finishes before the first request, so no download can start during a hold
export const init: ServerInit = initYoutube;

const PUBLIC_PATHS = ['/login', '/_app/'];
const PUBLIC_FILES = ['/sw.js', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];

function isPublic(pathname: string): boolean {
	return (
		PUBLIC_FILES.includes(pathname) ||
		PUBLIC_PATHS.some((p) => pathname.startsWith(p)) ||
		pathname.startsWith('/favicon')
	);
}

export const handle: Handle = async ({ event, resolve }) => {
	if (!authEnabled) {
		event.locals.authenticated = true;
		return resolve(event);
	}

	const token = event.cookies.get('session') ?? '';
	event.locals.authenticated = validateSession(token);

	if (event.locals.authenticated || isPublic(event.url.pathname)) {
		return resolve(event);
	}

	// A signed link opens one media file for apps that don't have the cookie
	const mediaToken = event.url.searchParams.get('t');
	if (
		mediaToken &&
		(event.request.method === 'GET' || event.request.method === 'HEAD') &&
		event.url.pathname.startsWith('/api/media/') &&
		verifyMediaToken(event.url.pathname, mediaToken)
	) {
		return resolve(event);
	}

	// Unauthenticated API requests get 401
	if (event.url.pathname.startsWith('/api/')) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	// Unauthenticated page requests redirect to login
	redirect(303, '/login');
};
