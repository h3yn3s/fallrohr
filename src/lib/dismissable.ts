/**
 * Attach to a `<details class="dropdown">` menu. Closes it on Escape and on any
 * click outside, which includes the button of another menu.
 */
export function dismissable(menu: HTMLDetailsElement) {
	function onClick(e: MouseEvent) {
		if (!menu.open || !(e.target instanceof Element) || menu.contains(e.target)) return;
		menu.open = false;
		// A click that dismisses the menu must not also open or download the video
		// or channel it lands on. Another menu's button still works.
		if (e.target.closest('[role="link"], [data-row-link]') && !e.target.closest('summary')) {
			e.preventDefault();
			e.stopPropagation();
		}
	}

	function onKeydown(e: KeyboardEvent) {
		if (!menu.open || e.key !== 'Escape') return;
		// Keeps a surrounding dialog open
		e.preventDefault();
		menu.open = false;
		menu.querySelector('summary')?.focus();
	}

	// Capture phase, because the video rows and menus stop propagation
	window.addEventListener('click', onClick, true);
	window.addEventListener('keydown', onKeydown, true);
	return () => {
		window.removeEventListener('click', onClick, true);
		window.removeEventListener('keydown', onKeydown, true);
	};
}
