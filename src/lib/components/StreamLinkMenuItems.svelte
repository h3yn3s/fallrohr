<script lang="ts">
	import { onMount } from 'svelte';

	// Rendered only while the menu is open, so the signed link is always fresh
	let { videoId, onopenwith }: { videoId: string; onopenwith?: () => void } = $props();

	let path = $state<string | null>(null);
	let error = $state(false);
	let copied = $state(false);

	// Loaded before the click: browsers only allow copying right after one
	onMount(async () => {
		try {
			const res = await fetch(`/api/stream-link/${encodeURIComponent(videoId)}`);
			if (res.ok) path = (await res.json()).path;
			error = !res.ok;
		} catch {
			error = true;
		}
	});

	const streamUrl = $derived(`${location.origin}${path}`);
	// Android shows its app picker for video/mp4 (ES Explorer, VLC, ...).
	// Without a matching app, the browser falls back to playing the link itself.
	const isAndroid = /Android/i.test(navigator.userAgent);
	const openWithUrl = $derived(
		`intent://${location.host}${path}#Intent;scheme=${location.protocol.slice(0, -1)};action=android.intent.action.VIEW;type=video/mp4;S.browser_fallback_url=${encodeURIComponent(streamUrl)};end`
	);

	async function copyStreamLink(e: MouseEvent & { currentTarget: HTMLElement }) {
		const parent = e.currentTarget.parentElement!;
		try {
			// Only available on HTTPS or localhost
			await navigator.clipboard.writeText(streamUrl);
		} catch {
			const field = document.createElement('textarea');
			field.value = streamUrl;
			field.style.position = 'fixed';
			field.style.opacity = '0';
			// Next to the button, because an open dialog blocks everything outside it
			parent.appendChild(field);
			field.select();
			document.execCommand('copy');
			field.remove();
		}
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}
</script>

{#if path}
	{#if isAndroid}
		<li><a href={openWithUrl} onclick={onopenwith}>Open with…</a></li>
	{/if}
	<li>
		<button onclick={copyStreamLink}>{copied ? 'Link copied' : 'Copy stream link'}</button>
	</li>
{:else}
	{#if isAndroid}
		<li class="menu-disabled"><span>Open with…</span></li>
	{/if}
	<li class="menu-disabled">
		<span>{error ? 'Stream link unavailable' : 'Copy stream link'}</span>
	</li>
{/if}
