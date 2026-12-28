<script lang="ts">
	import type { Channel } from '$lib/channel-types';
	import { channelStatus } from '$lib/channels';
	import ChannelStatusIcon from '$lib/components/ChannelStatusIcon.svelte';
	import { dismissable } from '$lib/dismissable';

	let { channel }: { channel: Channel } = $props();
</script>

<!-- The icon explains itself on tap, because touch screens have no tooltips -->
<details class="dropdown shrink-0" {@attach dismissable}>
	<summary class="btn btn-circle btn-ghost btn-xs">
		<ChannelStatusIcon {channel} />
	</summary>
	<p
		class="dropdown-content z-30 w-52 rounded-box border bg-base-100 p-3 text-sm font-normal break-words shadow-lg"
	>
		{channelStatus(channel).text}
	</p>
</details>
