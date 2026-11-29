/**
 * The two things the app asks the operating system for. Both are DYNAMIC
 * imports: the mock fixtures and the headless sweep run this bundle in a plain
 * browser with no Tauri module. A failure is a `false`/`null`, never a throw.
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
 * `null` means the person cancelled: different from picking nothing, and it must
 * not clear a working selection.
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
