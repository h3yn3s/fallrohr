<script lang="ts">
	import { conversionAction, jobs } from '$lib/jobs.svelte';
	import type { VideoConversion } from '$lib/job-types';

	// Rendered only while the menu is open, so the state is loaded on demand
	let { videoId }: { videoId: string } = $props();

	let conversion = $state<VideoConversion | null>(null);
	let error = $state(false);

	async function load() {
		try {
			const res = await fetch(`/api/convert?id=${encodeURIComponent(videoId)}`);
			if (res.ok) conversion = await res.json();
			error = !res.ok;
		} catch {
			error = true;
		}
	}

	// Loads again whenever the server reports conversion progress
	$effect(() => {
		void jobs.conversion;
		void load();
	});

	async function convert() {
		await conversionAction('convert', videoId);
		await load();
	}

	const busyLabel = $derived.by(() => {
		if (error) return 'Conversion unavailable';
		if (!conversion) return 'Convert for Chromecast';
		const paused = jobs.conversion?.paused;
		switch (conversion.state) {
			case 'checking':
				return 'Checking format';
			case 'waiting':
				return paused ? 'Conversion paused' : 'Waiting to convert';
			case 'converting':
				return `${paused ? 'Paused at' : 'Converting'} ${conversion.progress ?? 0}%`;
			case 'ok':
				return 'Ready for Chromecast';
		}
	});
</script>

{#if !error && (conversion?.state === 'idle' || conversion?.state === 'failed')}
	<li>
		<button onclick={convert}>
			{conversion.state === 'failed' ? 'Retry Chromecast conversion' : 'Convert for Chromecast'}
		</button>
	</li>
{:else}
	<li class="menu-disabled"><span>{busyLabel}</span></li>
{/if}
