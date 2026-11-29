/**
 * The two things the app asks the operating system for.
 *
 * Both are DYNAMIC imports on purpose. The same bundle is loaded in a plain
 * browser for the mock fixtures and the headless sweep, where neither Tauri
 * module exists — a static import would break every fixture route. A failure is
 * a `false`/`null`, never a thrown error that takes a screen down.
 */

/** Show a file in its folder, so a person can look before deleting anything. */
export async function revealPath(path: string): Promise<boolean> {
	try {
		const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
		await revealItemInDir(path);
		return true;
	} catch {
		return false;
	}
}

/**
 * Pick folders with the system picker.
 *
 * `null` means the person cancelled, which is different from picking nothing and
 * must not clear a working selection.
 */
export async function chooseFolders(startIn?: string): Promise<string[] | null> {
	try {
		const { open } = await import('@tauri-apps/plugin-dialog');
		const picked = await open({
			directory: true,
			multiple: true,
			title: 'Choose folders to compare',
			...(startIn ? { defaultPath: startIn } : {})
		});
		if (picked === null) return null;
		return Array.isArray(picked) ? picked : [picked];
	} catch {
		return null;
	}
}
