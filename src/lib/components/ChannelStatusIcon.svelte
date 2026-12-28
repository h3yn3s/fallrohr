<script lang="ts">
	import type { Channel } from '$lib/channel-types';
	import { channelStatus } from '$lib/channels';

	let { channel }: { channel: Channel } = $props();

	const status = $derived(channelStatus(channel));
</script>

<svg
	class="h-4 w-4 shrink-0 {status.color}"
	fill="none"
	stroke="currentColor"
	stroke-width="2"
	viewBox="0 0 24 24"
	role="img"
	aria-label={status.text}
>
	<title>{status.text}</title>
	<circle cx="12" cy="12" r="9" />
	<path stroke-linecap="round" d="M12 7.5v5.5m0 3.4v.1" />
</svg>
