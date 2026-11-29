/**
 * Which mounted volumes may be the archive: not the root mount, not the boot
 * filesystem, not anything read-only or unverifiable — internal disks are fine.
 * `null` means a legitimate choice; a sentence means here is why it is refused,
 * and the row stays without its button.
 */
import type { Volume } from '#lib/engine/protocol.ts';

const BOOT_PATHS = ['/boot', '/efi', '/boot/efi'];

export function destinationRefusal(volume: Volume): string | null {
	// A failed access check is never read as writable. `null` means the engine
	// could not tell, which is a different answer from "no".
	if (volume.readOnly === true) return 'read-only';
	if (volume.readOnly === null) return 'access unknown';

	const mount = volume.mountPoint.replace(/\/+$/, '') || '/';
	if (mount === '/') return 'root filesystem';
	if (BOOT_PATHS.some((path) => mount === path || mount.startsWith(`${path}/`))) {
		return 'boot filesystem';
	}
	return null;
}
