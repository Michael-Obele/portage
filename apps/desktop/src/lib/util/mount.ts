/**
 * Path containment, in one place: `startsWith` alone would let `/media/x/2TB2`
 * pass as inside `/media/x/2TB`.
 */

/**
 * True when `child` is `parent` or sits underneath it. An empty parent matches
 * nothing, so a mount point that could not be read contains nothing.
 */
export function isInsideMount(child: string, parent: string): boolean {
	if (parent === '') return false;
	if (parent === '/') return child.startsWith('/');
	// A trailing slash names the same directory.
	const root = parent.replace(/\/+$/, '');
	return child === root || child.startsWith(`${root}/`);
}
