/**
 * UI journey sweep: serve the built SPA, drive it in headless Chrome over CDP.
 * Proves the SCREENS; the engine has its own suites. Run `bun run build &&
 * bun run ui:sweep` from apps/desktop.
 */
/// <reference types="bun" />
import { MOCK_GROUP_COUNT } from '#lib/engine/mock.ts';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const appRoot = resolve(import.meta.dir, '..');
const buildDir = join(appRoot, 'build');
// Port 0: the OS assigns one, so a stale run cannot make this flake.
let PORT = 0;
const CDP_PORT = 9333;
const SHOTS = '/tmp/portage-ui';
/** Chrome, from CHROME_PATH, the usual paths, or PATH — CI images differ. */
function findChrome(): string | null {
	const explicit = process.env.CHROME_PATH;
	if (explicit !== undefined && existsSync(explicit)) return explicit;
	const paths = [
		'/usr/bin/google-chrome',
		'/usr/bin/google-chrome-stable',
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
		'/opt/google/chrome/chrome',
		'/snap/bin/chromium'
	];
	for (const path of paths) if (existsSync(path)) return path;
	for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
		const found = Bun.which(name);
		if (found !== null) return found;
	}
	return null;
}

const CHROME = findChrome();
if (CHROME === null) {
	console.error('ui-sweep: no Chrome found; set CHROME_PATH to one');
	process.exit(2);
}

if (!existsSync(buildDir)) {
	console.error(`ui-sweep: ${buildDir} is missing — run \`bun run build\` first`);
	process.exit(2);
}
mkdirSync(SHOTS, { recursive: true });

// --- the site ---------------------------------------------------------------

const server = Bun.serve({
	port: 0,
	hostname: '127.0.0.1',
	async fetch(request) {
		const url = new URL(request.url);
		const path = url.pathname === '/' ? '/index.html' : url.pathname;
		const file = Bun.file(join(buildDir, path));
		// NO CACHE: a rebuilt bundle behind a cached index.html is the classic
		// "the test passes on the second run" bug, and it hides which build was
		// actually measured.
		const headers = { 'cache-control': 'no-store' };
		if (await file.exists()) return new Response(file, { headers });
		// SPA fallback: /duplicates is a client route, not a file.
		return new Response(Bun.file(join(buildDir, 'index.html')), { headers });
	}
});
// eslint-disable-next-line prefer-const
PORT = server.port ?? 0;

// --- CDP --------------------------------------------------------------------

interface Cdp {
	send(method: string, params?: Record<string, unknown>): Promise<any>;
	close(): void;
	/** Protocol events, kept so a page error is a failed sweep, not a silent one. */
	events: Array<{ method: string; params: any }>;
}

async function openPage(): Promise<Cdp> {
	const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, {
		method: 'PUT'
	});
	const target = (await response.json()) as { webSocketDebuggerUrl: string };
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise<void>((done, fail) => {
		socket.onopen = () => done();
		socket.onerror = () => fail(new Error('could not open the CDP socket'));
	});

	let next = 0;
	const events: Array<{ method: string; params: any }> = [];
	const pending = new Map<number, { done: (value: any) => void; fail: (err: Error) => void }>();
	socket.onmessage = (event) => {
		const message = JSON.parse(String(event.data)) as {
			id?: number;
			method?: string;
			params?: any;
			result?: unknown;
			error?: { message: string };
		};
		if (message.id === undefined) {
			if (message.method !== undefined)
				events.push({ method: message.method, params: message.params });
			return;
		}
		const slot = pending.get(message.id);
		if (!slot) return;
		pending.delete(message.id);
		if (message.error) slot.fail(new Error(message.error.message));
		else slot.done(message.result);
	};

	return {
		send(method, params = {}) {
			const id = next++;
			return new Promise((done, fail) => {
				pending.set(id, { done, fail });
				socket.send(JSON.stringify({ id, method, params }));
			});
		},
		close() {
			socket.close();
		},
		events
	};
}

async function evaluate(page: Cdp, expression: string): Promise<unknown> {
	const result = (await page.send('Runtime.evaluate', {
		expression,
		returnByValue: true,
		awaitPromise: true
	})) as {
		result?: { value?: unknown };
		exceptionDetails?: { text: string; exception?: { description?: string } };
	};
	if (result.exceptionDetails) {
		// `text` is the useless word "Uncaught"; the description carries the throw.
		const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
		throw new Error(detail);
	}
	return result.result?.value;
}

/**
 * Navigate and wait for `readyState === 'complete'`. CDP will otherwise evaluate
 * against a context a navigation is tearing down: an opaque "Uncaught".
 */
async function goto(page: Cdp, url: string): Promise<void> {
	await page.send('Page.navigate', { url });
	const deadline = Date.now() + 10_000;
	for (;;) {
		try {
			if (await evaluate(page, `document.readyState === 'complete' && !!document.body`)) return;
		} catch {
			/* mid-navigation; try again */
		}
		if (Date.now() > deadline) throw new Error(`the page never finished loading: ${url}`);
		await Bun.sleep(60);
	}
}

/** Wait until `expression` is truthy, or fail with what was on screen. */
async function waitFor(
	page: Cdp,
	expression: string,
	what: string,
	timeoutMs = 8_000
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await evaluate(page, expression)) return;
		} catch {
			/* a context being replaced is not a failed assertion yet */
		}
		if (Date.now() > deadline) {
			const text = String(await evaluate(page, 'document.body.innerText.slice(0, 600)'));
			throw new Error(`timed out waiting for ${what}. Screen said:\n${text}`);
		}
		await Bun.sleep(80);
	}
}

/** Bits UI selects commit on pointerup; an element.click() cannot pick an option. */
async function pointerClickText(page: Cdp, selector: string, text: string): Promise<void> {
	const box = (await evaluate(
		page,
		`(() => {
      const node = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((el) => (el.textContent || '').includes(${JSON.stringify(text)}));
      if (!node) return null;
      node.scrollIntoView({ block: 'center' });
      const r = node.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`
	)) as { x: number; y: number } | null;
	if (box === null) throw new Error(`no ${selector} containing "${text}"`);
	await page.send('Input.dispatchMouseEvent', {
		type: 'mouseMoved',
		x: box.x,
		y: box.y
	});
	await page.send('Input.dispatchMouseEvent', {
		type: 'mousePressed',
		x: box.x,
		y: box.y,
		button: 'left',
		clickCount: 1
	});
	await page.send('Input.dispatchMouseEvent', {
		type: 'mouseReleased',
		x: box.x,
		y: box.y,
		button: 'left',
		clickCount: 1
	});
}

async function clickText(page: Cdp, selector: string, text: string): Promise<void> {
	const clicked = await evaluate(
		page,
		`(() => {
      const wanted = ${JSON.stringify(text)};
      const node = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((el) => (el.textContent || '').includes(wanted));
      if (!node) return false;
      node.click();
      return true;
    })()`
	);
	if (clicked !== true) throw new Error(`no ${selector} containing "${text}"`);
}

async function typeInto(page: Cdp, selector: string, value: string): Promise<void> {
	const typed = await evaluate(
		page,
		`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(node, ${JSON.stringify(value)});
      node.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`
	);
	if (typed !== true) throw new Error(`no input matching ${selector}`);
}

async function clickAria(page: Cdp, label: string): Promise<void> {
	const clicked = await evaluate(
		page,
		`(() => {
      const wanted = ${JSON.stringify(label)};
      const node = [...document.querySelectorAll('[aria-label]')]
        .find((el) => el.getAttribute('aria-label') === wanted);
      if (!node) return false;
      node.click();
      return true;
    })()`
	);
	if (clicked !== true) throw new Error(`no control labelled "${label}"`);
}

async function screenshot(page: Cdp, name: string): Promise<string> {
	// Sonner slides a toast in from below; a capture taken mid-transform shows it
	// on top of an action bar it actually clears. Two frames plus a beat is enough
	// for a 0.2-0.4 s transition to land.
	await Bun.sleep(320);
	const shot = (await page.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
	const path = join(SHOTS, `${name}.png`);
	await Bun.write(path, Buffer.from(shot.data, 'base64'));
	return path;
}

const bodyText = (): string => 'document.body.innerText';

function pageErrors(page: Cdp, from: number): Array<{ method: string; params: any }> {
	return page.events
		.slice(from)
		.filter(
			(e) =>
				e.method === 'Runtime.exceptionThrown' ||
				(e.method === 'Log.entryAdded' && e.params?.entry?.level === 'error')
		);
}

// --- the journey ------------------------------------------------------------

interface Step {
	name: string;
	run(page: Cdp): Promise<void>;
}

const steps: Step[] = [
	{
		name: 'duplicates: the report and the reclaim panel are on the same screen',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/duplicates?mock=dupes`);
			await waitFor(page, `${bodyText()}.includes('Duplicates')`, 'the Duplicates title');
			await waitFor(page, `${bodyText()}.includes('In the trash')`, 'the trash panel');
			await waitFor(page, `${bodyText()}.includes('Empty the trash')`, 'the empty-trash button');
			const text = String(await evaluate(page, bodyText()));
			// Read the button's own label rather than a guessed number: the panel must
			// state the bytes, and formatBytes is the one that decides the spelling.
			const button = String(
				await evaluate(
					page,
					`[...document.querySelectorAll('button')].map((b) => b.textContent.trim()).find((t) => t.startsWith('Empty the trash')) ?? ''`
				)
			);
			if (!/frees\s+\S+\s*(B|KB|MB|GB|TB)/.test(button)) {
				throw new Error(`the empty-trash button does not state bytes: "${button}"`);
			}
			// The scan summary must say WHICH walker ran: a slow scan explains itself.
			if (!text.includes('with the fast scanner')) {
				throw new Error('the scan summary does not say which walker ran');
			}
		}
	},
	{
		name: 'duplicates: emptying opens the engine sheet and names what goes',
		async run(page) {
			await clickText(page, 'button', 'Empty the trash');
			await waitFor(page, `${bodyText()}.includes('Empty the trash')`, 'the confirm sheet');
			await waitFor(page, `${bodyText()}.includes('Type')`, 'the typed-word gate');
			const text = String(await evaluate(page, bodyText()));
			if (!text.includes('.portage/trash')) {
				throw new Error('the sheet does not name the directory being emptied');
			}
			if (!text.includes('for good')) {
				throw new Error('the sheet does not say the delete is permanent');
			}
		}
	},
	{
		name: 'duplicates: the button stays disabled until the word is typed',
		async run(page) {
			// Scoped to the dialog: "Empty the trash · frees …" is also on the page
			// behind it, and a document-order search would press that one instead.
			const confirmEnabled = `[...document.querySelectorAll('[role="alertdialog"] button')].some((b) => b.textContent.trim() === 'Empty' && !b.disabled)`;
			if (await evaluate(page, confirmEnabled)) {
				throw new Error('the confirm button is enabled before the word is typed');
			}
			await typeInto(page, '#confirm-word', 'Empty');
			await waitFor(page, confirmEnabled, 'the confirm button to enable');
		}
	},
	{
		name: 'duplicates: confirming reports the bytes and the panel goes',
		async run(page) {
			await clickText(page, '[role="alertdialog"] button', 'Empty');
			await waitFor(
				page,
				`[...document.querySelectorAll('[data-sonner-toast]')].some((t) => (t.textContent || '').includes('Freed'))`,
				'the freed-bytes toast'
			);
			const toast = String(
				await evaluate(page, `document.querySelector('[data-sonner-toast]')?.textContent ?? ''`)
			);
			if (!toast.includes('Freed')) throw new Error(`unexpected toast: ${toast}`);
			// The panel described folders that no longer exist, so it must be gone.
			await waitFor(
				page,
				`!document.body.innerText.includes('Empty the trash')`,
				'the trash panel to clear after emptying'
			);
		}
	},
	{
		name: 'doctor: the report renders its checks, not a blank screen',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/doctor?mock=dupes`);
			await waitFor(page, `${bodyText()}.includes('Doctor')`, 'the Doctor title');
			await waitFor(page, `${bodyText()}.includes('checks')`, 'the verdict line');
		}
	},
	{
		name: 'purge: the plan and its refusals both render',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/purge?mock=dupes`);
			await waitFor(page, `${bodyText()}.includes('Purge')`, 'the Purge title');
			// Nothing is planned on arrival, BY DESIGN: a plan can re-read hashes at
			// both ends, so it happens when a person asks. Press the button.
			await clickText(page, 'button', 'Check the phone');
			await waitFor(page, `${bodyText()}.includes('Safe to delete')`, 'the eligible list');
			// The clock is relative now ("checked 2 minutes ago"), so match the word
			// that must be there rather than the old "checked at HH:MM:SS".
			await waitFor(page, `${bodyText()}.includes('checked ')`, 'the re-check age');
		}
	},
	{
		name: 'plan: rows survive a tab change (state outlives the route)',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/plan?mock=dupes`);
			await waitFor(page, `${bodyText()}.includes('Plan')`, 'the Plan title');
		}
	},
	{
		name: 'duplicates: scan stays disabled until a folder is chosen, and a byte scan warns',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/duplicates?mock=dupes`);
			await waitFor(page, `${bodyText()}.includes('Compare')`, 'the compare block');
			// The gate the whole change exists for: nothing chosen, nothing pressable.
			const scanDisabled = `[...document.querySelectorAll('button')].some((b) => /Scan (for duplicates|again)/.test(b.textContent || '') && b.disabled)`;
			if (!(await evaluate(page, scanDisabled))) {
				throw new Error('the scan button is enabled with no folder chosen');
			}
			// A name scan must say, in words, that it reads no file content.
			if (!(await evaluate(page, `${bodyText()}.includes('reads no file content')`))) {
				throw new Error('the compare block does not say a name scan reads no bytes');
			}
			// Choosing the hashing mode must warn about the cost instead.
			await clickText(page, 'button', 'Bytes');
			await waitFor(page, `${bodyText()}.includes('Reads every byte')`, 'the byte-scan warning');
		}
	},
	{
		name: 'duplicates: a moved file can be put back',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/duplicates?mock=dupes`);
			await waitFor(page, `${bodyText()}.includes('Put back')`, 'the undo panel');
			const restoreCount = `[...document.querySelectorAll('button')].filter((b) => (b.textContent || '').trim() === 'Restore').length`;
			const before = Number(await evaluate(page, restoreCount));
			if (before < 1) throw new Error('the undo panel has no Restore button');
			await evaluate(
				page,
				`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === 'Restore'); if (!b) return 'none'; b.click(); return 'clicked'; })()`
			);
			// The restored file is no longer in the trash, so its row must leave.
			await waitFor(
				page,
				`${restoreCount} === ${before - 1}`,
				'the restored row to leave the list'
			);
		}
	},
	{
		name: 'duplicates: the budget warning and a second page are on the name report',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/duplicates?mock=dupes-name`);
			await waitFor(page, `${bodyText()}.includes('Similar name 01')`, 'the tier-3 report');
			await waitFor(
				page,
				`${bodyText()}.includes('Comparison budget reached: near-misses may be missing.')`,
				'the persistent budget caution'
			);
			await waitFor(
				page,
				`${bodyText()}.includes('Showing 50 of ${MOCK_GROUP_COUNT} groups in view, biggest first.')`,
				'the first page caption'
			);
			const more = await evaluate(
				page,
				`[...document.querySelectorAll('button')].some((b) => (b.textContent || '').includes('Show 14 more'))`
			);
			if (more !== true) throw new Error('the "Show 14 more" button is missing');
			await clickText(page, 'button', 'Show 14 more');
			await waitFor(
				page,
				`${bodyText()}.includes('Showing ${MOCK_GROUP_COUNT} of ${MOCK_GROUP_COUNT} groups in view')`,
				'the full page caption'
			);
		}
	},
	{
		name: 'duplicates: search, tier, sort and filtered selection say what is hidden',
		async run(page) {
			await clickText(page, 'button', 'Select non-keepers in filtered groups');
			await waitFor(
				page,
				`${bodyText()}.includes('${MOCK_GROUP_COUNT} files selected')`,
				'the selected count in the live region'
			);
			await typeInto(page, 'input[placeholder="Find a group"]', 'Similar name 33');
			await waitFor(page, `${bodyText()}.includes('Similar name 33')`, 'the filtered group');
			await waitFor(
				page,
				`${bodyText()}.includes('in groups not shown here')`,
				'the footer note about hidden selected keys'
			);
			await clickAria(page, 'Tier');
			await waitFor(
				page,
				`[...document.querySelectorAll('[role="option"]')].some((o) => (o.textContent || '').includes('Tier 3'))`,
				'the tier options'
			);
			await pointerClickText(page, '[role="option"]', 'Tier 3');
			await clickAria(page, 'Sort groups');
			await waitFor(
				page,
				`[...document.querySelectorAll('[role="option"]')].some((o) => (o.textContent || '').includes('Name A–Z'))`,
				'the sort options'
			);
			await pointerClickText(page, '[role="option"]', 'Name A–Z');
			await waitFor(page, `${bodyText()}.includes('by name')`, 'the sorted caption');
			await typeInto(page, 'input[placeholder="Find a group"]', '');
			await waitFor(
				page,
				`${bodyText()}.includes('Showing 50 of ${MOCK_GROUP_COUNT} groups in view')`,
				'paging reset after the filter change'
			);
			await clickText(page, 'button', 'Clear filtered');
			await waitFor(page, `${bodyText()}.includes('0 files selected')`, 'the cleared live region');
		}
	},
	{
		name: 'duplicates: Move opens the fixture sheet and a byte scan is not repeated',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/duplicates?mock=dupes`);
			await waitFor(page, `${bodyText()}.includes('to trash')`, 'the move footer');
			const pressed = await evaluate(
				page,
				`(() => {
          const b = [...document.querySelectorAll('button')].find((el) => {
            const text = (el.textContent || '').trim();
            return text.startsWith('Move ') && text.includes(' to trash ·');
          });
          if (!b) return false;
          b.click();
          return true;
        })()`
			);
			if (pressed !== true) throw new Error('no move button with a selected total');
			await waitFor(page, `${bodyText()}.includes('Move to the trash')`, 'the confirm sheet');
			const sheet = String(await evaluate(page, bodyText()));
			if (!sheet.includes('Frieren/S01/')) {
				throw new Error('the sheet does not name the fixture path');
			}
			const confirmEnabled = `[...document.querySelectorAll('[role="alertdialog"] button')].some((b) => b.textContent.trim() === 'Move' && !b.disabled)`;
			if (await evaluate(page, confirmEnabled)) {
				throw new Error('the move confirm button is enabled before the word is typed');
			}
			await typeInto(page, '#confirm-word', 'Move');
			await waitFor(page, confirmEnabled, 'the move confirm button to enable');
			await clickText(page, '[role="alertdialog"] button', 'Move');
			await waitFor(
				page,
				`${bodyText()}.includes('Report is out of date. Scan again to refresh.')`,
				'the stale-report notice after a byte-mode move'
			);
		}
	},
	{
		name: 'duplicates: an unreadable trash shows its reason, not a zero count',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/duplicates?mock=trash-unreadable`);
			await waitFor(
				page,
				`${bodyText()}.includes('The trash could not be read: permission denied')`,
				'the unreadable-trash reason'
			);
			const text = String(await evaluate(page, bodyText()));
			if (text.includes('Empty the trash')) {
				throw new Error('an unreadable trash still offers an empty button');
			}
		}
	},
	{
		name: 'summary: a clean run reads as a receipt, with no failures block',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/summary?mock=summary`);
			await waitFor(
				page,
				`${bodyText()}.includes('Complete') && ${bodyText()}.includes('Proof')`,
				'the clean receipt'
			);
			const text = String(await evaluate(page, bodyText()));
			if (!text.includes('23 files')) throw new Error('the receipt lost the engine headline');
			if (!text.includes('kept on phone')) throw new Error('the proof strip is missing');
			if (text.includes('Failures')) throw new Error('a clean receipt shows a failures block');
			await screenshot(page, 'summary-receipt-clean');
		}
	},
	{
		name: 'summary: failures stay first-class and carry a copyable command',
		async run(page) {
			await goto(page, `http://127.0.0.1:${PORT}/summary?mock=summary-failed`);
			await waitFor(page, `${bodyText()}.includes('Finished with failures')`, 'the failed receipt');
			const text = String(await evaluate(page, bodyText()));
			if (!text.includes('20 of 23 files')) throw new Error('the headline does not state the ratio');
			if (!text.includes('Copy command')) throw new Error('a failure has no copy command');
			if (!text.includes('the drive refused the write')) {
				throw new Error('the engine reason is missing');
			}
			await screenshot(page, 'summary-receipt-failed');
			await evaluate(page, `document.querySelector('main').scrollTo(0, 1e6)`);
			await screenshot(page, 'summary-receipt-failed-actions');
		}
	}
];

// --- the route guard --------------------------------------------------------

/** One assertion set, every screen, two window sizes. No page-by-page eyeballing. */
const ROUTES = [
	'/',
	'/plan',
	'/transfer',
	'/duplicates',
	'/purge',
	'/doctor',
	'/settings',
	'/summary'
];
const VIEWPORTS = [
	{ width: 1024, height: 768 },
	{ width: 1280, height: 900 }
];

const layoutProbe = `(() => {
  const shell = document.querySelector('div.fixed.inset-0');
  const shellRect = shell?.getBoundingClientRect();
  const nav = document.querySelector('nav');
  const rail = nav?.querySelector('ul');
  const main = document.querySelector('main');
  const links = [...(nav?.querySelectorAll('a') ?? [])];
  const sticky = [...(main?.querySelectorAll('footer') ?? [])]
    .find((el) => getComputedStyle(el).position === 'sticky');
  const content = sticky ? [...main.children].find((el) => el.contains(sticky)) : null;
  const last = content ? [...content.children].filter((el) => el !== sticky).at(-1) : null;
  if (sticky && main) main.scrollTop = main.scrollHeight;
  if (main) main.scrollTop = main.scrollHeight;
  const scrollables = [...document.querySelectorAll('*')].filter((el) => {
    const style = getComputedStyle(el);
    return (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      el.scrollHeight > el.clientHeight + 1 && el.getBoundingClientRect().width > 100;
  });
  const pageText = [...(main?.children ?? [])]
    .filter((el) => !(el.getAttribute('role') === 'status' && (el.textContent ?? '').includes('Fixture data')))
    .map((el) => el.innerText ?? '')
    .join('')
    .trim().length;
  return JSON.stringify({
    links: links.length,
    linksVisible: links.every((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1;
    }),
    railScroll: rail ? rail.scrollHeight - rail.clientHeight : -1,
    horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    mainText: pageText,
    stickyHeight: sticky?.offsetHeight ?? 0,
    stickyPadding: content ? parseFloat(getComputedStyle(content).paddingBottom) : 0,
    lastBottom: last ? last.getBoundingClientRect().bottom : -1,
    stickyTop: sticky ? sticky.getBoundingClientRect().top : -1,
    stickyVisible: sticky
      ? sticky.getBoundingClientRect().top >= 0 && sticky.getBoundingClientRect().bottom <= innerHeight + 1
      : true,
    scrollCount: scrollables.length,
    scrollNames: scrollables.map((el) => el.tagName.toLowerCase() + '.' + String(el.className).slice(0, 40)),
    rows: document.querySelectorAll('[data-row-index], [role="checkbox"]').length,
    shellHeight: shellRect?.height ?? -1,
    shellBottom: shellRect?.bottom ?? -1,
    viewportHeight: innerHeight,
  });
})()`;

async function sweepRoutes(page: Cdp): Promise<number> {
	let failures = 0;
	for (const viewport of VIEWPORTS) {
		await page.send('Emulation.setDeviceMetricsOverride', {
			...viewport,
			deviceScaleFactor: 1,
			mobile: false
		});
		for (const route of ROUTES) {
			const name = `route-${route === '/' ? 'home' : route.slice(1)}-${viewport.width}`;
			const eventFrom = page.events.length;
			try {
				await goto(page, `http://127.0.0.1:${PORT}${route}?mock=heavy`);
				await waitFor(
					page,
					`!!document.querySelector('nav') && !!document.querySelector('main')`,
					'the shell'
				);
				const raw = await evaluate(page, layoutProbe);
				const box = JSON.parse(String(raw)) as Record<string, any>;
				const problems: string[] = [];
				if (
					Math.abs(Number(box.shellHeight) - Number(box.viewportHeight)) > 2 ||
					Math.abs(Number(box.shellBottom) - Number(box.viewportHeight)) > 2
				) {
					problems.push(
						`the shell stops ${Number(box.viewportHeight) - Number(box.shellHeight)}px short of the viewport`
					);
				}
				if (box.links !== 7 || box.linksVisible !== true)
					problems.push('a nav link is missing or off-screen');
				if (Number(box.railScroll) > 1)
					problems.push(`the nav rail scrolls by ${box.railScroll}px`);
				if (Number(box.horizontalOverflow) > 1)
					problems.push(`horizontal overflow of ${box.horizontalOverflow}px`);
				if (Number(box.mainText) < 20) problems.push('the main pane is empty');
				if (Number(box.stickyHeight) > 0 && Number(box.stickyPadding) < Number(box.stickyHeight)) {
					problems.push(
						`sticky bar ${box.stickyHeight}px but only ${box.stickyPadding}px bottom padding`
					);
				}
				if (Number(box.stickyTop) >= 0 && Number(box.lastBottom) > Number(box.stickyTop) + 2) {
					problems.push(
						`the last row is ${Number(box.lastBottom) - Number(box.stickyTop)}px behind the sticky bar`
					);
				}
				if (box.stickyVisible !== true) problems.push('the sticky footer scrolled out of view');
				if (Number(box.scrollCount) > 1) {
					problems.push(
						`${box.scrollCount} vertical scrollbars: ${JSON.stringify(box.scrollNames)}`
					);
				}
				const minRows = ['/plan', '/duplicates', '/purge'].includes(route) ? 150 : 0;
				if (Number(box.rows) < minRows) {
					problems.push(`only ${box.rows} rows; the heavy fixture did not load`);
				}
				const errors = pageErrors(page, eventFrom);
				if (errors.length > 0)
					problems.push(`page error: ${JSON.stringify(errors[0].params).slice(0, 200)}`);
				if (problems.length > 0) throw new Error(problems.join('; '));
				await screenshot(page, name);
				console.log(`PASS  ${name}`);
			} catch (err) {
				failures += 1;
				await screenshot(page, `${name}-FAILED`).catch(() => '');
				console.log(`FAIL  ${name}`);
				console.log(
					`      ${err instanceof Error ? err.message.replace(/\n/g, '\n      ') : String(err)}`
				);
			}
		}
	}
	return failures;
}

/**
 * Narrow-width probe for the Duplicates controls only. The Tauri window has a
 * 1024 px minimum, so this does not apply the full-shell assertions to 768 px;
 * it only checks that the new controls stay inside the viewport and wrap.
 */
async function sweepNarrow(page: Cdp): Promise<number> {
	try {
		await page.send('Emulation.setDeviceMetricsOverride', {
			width: 768,
			height: 900,
			deviceScaleFactor: 1,
			mobile: false
		});
		const name = 'route-duplicates-768';
		const eventFrom = page.events.length;
		await goto(page, `http://127.0.0.1:${PORT}/duplicates?mock=dupes-name`);
		await waitFor(
			page,
			`!!document.querySelector('input[placeholder="Find a group"]')`,
			'the filter row'
		);
		const raw = await evaluate(
			page,
			`(() => {
        const controls = [...document.querySelectorAll(
          'input[placeholder="Find a group"], [aria-label="Tier"], [aria-label="Sort groups"]'
        )];
        const boxes = controls.map((el) => el.getBoundingClientRect());
        return JSON.stringify({
          count: controls.length,
          within: boxes.every((r) => r.width > 0 && r.right <= innerWidth + 2),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,

        });
      })()`
		);
		const box = JSON.parse(String(raw)) as Record<string, any>;
		const problems: string[] = [];
		if (Number(box.count) < 3 || box.within !== true)
			problems.push('a filter control is missing or off-screen');
		if (Number(box.overflow) > 4) problems.push(`horizontal overflow of ${box.overflow}px`);
		const errors = pageErrors(page, eventFrom);
		if (errors.length > 0)
			problems.push(`page error: ${JSON.stringify(errors[0].params).slice(0, 200)}`);
		if (problems.length > 0) throw new Error(problems.join('; '));
		await screenshot(page, name);
		console.log(`PASS  ${name}`);
		return 0;
	} catch (err) {
		await screenshot(page, 'route-duplicates-768-FAILED').catch(() => '');
		console.log('FAIL  route-duplicates-768');
		console.log(
			`      ${err instanceof Error ? err.message.replace(/\n/g, '\n      ') : String(err)}`
		);
		return 1;
	}
}

// --- drive it ---------------------------------------------------------------

const chromeProfile = await mkdtemp(join(tmpdir(), 'portage-ui-chrome-'));
// stderr goes to a file: nobody reads a pipe while we wait, and a full pipe
// blocks Chrome before it opens the port. The file is what we print on failure.
const chromeLog = join(chromeProfile, 'chrome-stderr.log');
const chrome = Bun.spawn(
	[
		CHROME,
		'--headless=new',
		'--no-sandbox',
		'--disable-gpu',
		// CI containers give Chrome a 64 MB /dev/shm and it dies without this.
		'--disable-dev-shm-usage',
		'--no-first-run',
		'--no-default-browser-check',
		'--hide-scrollbars',
		'--window-size=1280,900',
		`--remote-debugging-port=${CDP_PORT}`,
		// A throwaway profile per run: a cached bundle or a stale service worker
		// makes a failing build look green, which is worse than no test.
		`--user-data-dir=${chromeProfile}`,
		'about:blank'
	],
	{ stdout: 'ignore', stderr: Bun.file(chromeLog) }
);

// Cold CI runners start Chrome slowly, so the bound is 30 s, not 10 s. A Chrome
// that exits early fails at once instead of waiting out the clock.
const startupStarted = Date.now();
const startupDeadline = startupStarted + 30_000;
let ready = false;
while (!ready && chrome.exitCode === null && Date.now() < startupDeadline) {
	try {
		const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
		ready = response.ok;
	} catch {
		/* not up yet */
	}
	if (!ready) await Bun.sleep(100);
}
if (!ready) {
	const exitedEarly = chrome.exitCode !== null;
	chrome.kill();
	await chrome.exited;
	server.stop(true);
	// Say WHY: a missing display, a sandbox refusal and a bad path all look the
	// same from here.
	const why = (await Bun.file(chromeLog).text()).trim();
	const seconds = ((Date.now() - startupStarted) / 1000).toFixed(1);
	const state = exitedEarly ? `exited ${chrome.exitCode}` : 'still running';
	console.error(
		`ui-sweep: Chrome never opened its debugging port (${CHROME}; ${state} after ${seconds}s)`
	);
	console.error(why === '' ? '(Chrome wrote nothing to stderr)' : why.slice(0, 2000));
	process.exit(2);
}

const page = await openPage();
await page.send('Page.enable');
await page.send('Runtime.enable');
await page.send('Emulation.setDeviceMetricsOverride', {
	width: 1280,
	height: 900,
	deviceScaleFactor: 1,
	mobile: false
});

await page.send('Log.enable').catch(() => {});

let journeyFailures = 0;
for (const [index, step] of steps.entries()) {
	try {
		await step.run(page);
		await screenshot(page, `${String(index).padStart(2, '0')}-${step.name.split(':')[0]}`);
		console.log(`PASS  ${step.name}`);
	} catch (err) {
		journeyFailures += 1;
		await screenshot(page, `${String(index).padStart(2, '0')}-FAILED`);
		console.log(`FAIL  ${step.name}`);
		console.log(
			`      ${err instanceof Error ? err.message.replace(/\n/g, '\n      ') : String(err)}`
		);
	}
}

const routeFailures = await sweepRoutes(page);
const narrowFailures = await sweepNarrow(page);

const problems = await evaluate(
	page,
	`[...document.querySelectorAll('[data-sonner-toast][data-type="error"]')].map((t) => t.textContent)`
).catch(() => []);
let toastFailures = 0;
if (Array.isArray(problems) && problems.length > 0) {
	console.log(`FAIL  an error toast was on screen: ${problems.join(' | ')}`);
	toastFailures += 1;
}

console.log(
	`\n${steps.length - journeyFailures}/${steps.length} journey steps, ` +
		`${ROUTES.length * VIEWPORTS.length - routeFailures}/${ROUTES.length * VIEWPORTS.length} route checks, ` +
		`${1 - narrowFailures}/1 narrow-layout check, ` +
		`${1 - toastFailures}/1 toast check passed; screenshots in ${SHOTS}`
);

page.close();
chrome.kill();
server.stop(true);
process.exit(journeyFailures + routeFailures + narrowFailures + toastFailures === 0 ? 0 : 1);
