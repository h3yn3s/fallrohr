import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

const AUTH_USERNAME = process.env.AUTH_USERNAME ?? '';
const AUTH_PASSWORD = process.env.AUTH_PASSWORD ?? '';

export const authEnabled = AUTH_USERNAME.length > 0 && AUTH_PASSWORD.length > 0;

const sessions = new Set<string>();

export function validateCredentials(username: string, password: string): boolean {
	if (!authEnabled) return false;

	const userBuf = Buffer.from(username);
	const passBuf = Buffer.from(password);
	const expectedUser = Buffer.from(AUTH_USERNAME);
	const expectedPass = Buffer.from(AUTH_PASSWORD);

	const userMatch =
		userBuf.length === expectedUser.length && timingSafeEqual(userBuf, expectedUser);
	const passMatch =
		passBuf.length === expectedPass.length && timingSafeEqual(passBuf, expectedPass);

	return userMatch && passMatch;
}

export function createSession(): string {
	const token = randomBytes(32).toString('hex');
	sessions.add(token);
	return token;
}

export function validateSession(token: string): boolean {
	return sessions.has(token);
}

export function deleteSession(token: string): void {
	sessions.delete(token);
}

// Signed media links let apps without the session cookie (ES Explorer, VLC,
// a Chromecast) stream one file. The key comes from the password, so links
// survive a restart and stop working when the password changes.
const MEDIA_LINK_TTL_SECONDS = 24 * 60 * 60;
const mediaKey = createHash('sha256').update(`fallrohr-media-link:${AUTH_PASSWORD}`).digest();

function mediaSignature(path: string, expires: number): string {
	return createHmac('sha256', mediaKey).update(`${expires}:${path}`).digest('base64url');
}

/** Token for `?t=`, valid for one media path (e.g. /api/media/abc.mp4) for 24 hours. */
export function signMediaPath(path: string): string {
	const expires = Math.floor(Date.now() / 1000) + MEDIA_LINK_TTL_SECONDS;
	return `${expires}.${mediaSignature(path, expires)}`;
}

export function verifyMediaToken(path: string, token: string): boolean {
	if (!authEnabled) return false;
	const dot = token.indexOf('.');
	if (dot < 1) return false;
	const expires = Number(token.slice(0, dot));
	if (!Number.isSafeInteger(expires) || expires < Date.now() / 1000) return false;
	const given = Buffer.from(token.slice(dot + 1));
	const expected = Buffer.from(mediaSignature(path, expires));
	return given.length === expected.length && timingSafeEqual(given, expected);
}
