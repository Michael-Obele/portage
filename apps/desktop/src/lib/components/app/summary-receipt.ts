/**
 * The run summary's numbers and its CLI text — pure, so the screen only arranges
 * them. Every figure comes from the engine's `EngineSummary`, never a UI clock.
 */
import type { DeviceInfo, EngineSummary } from "#lib/engine/protocol.ts";
import { DASH, formatBytes, formatDuration, formatRate, plural, type RateUnit } from "#lib/util/format.ts";
import { baseName } from "#lib/components/app/plan-filters.ts";

export interface ReceiptHeadline {
	/** "23 files" or "20 of 23 files" — never a number the engine did not send. */
	files: string;
	bytes: string;
	duration: string;
	rate: string;
	/** The whole line, in the shape `screens.md` fixes. */
	sentence: string;
}

/** What the run amounts to, as one of five verdicts. */
export type ReceiptOutcome = 'complete' | 'partial' | 'failed' | 'empty' | 'stopped';

export interface ReceiptVerdict {
	outcome: ReceiptOutcome;
	/** The heading's word: a verdict, not a row state. */
	word: string;
	/** One sentence about what was and was not proven. No counters repeated. */
	sentence: string;
}

export function receiptOutcome(summary: EngineSummary): ReceiptOutcome {
	if (nothingMoved(summary)) return summary.failed > 0 ? 'failed' : 'empty';
	// Files were left untaken: "complete" would be a claim the run cannot make.
	if (summary.stoppedByUser || summary.stopped) return 'stopped';
	if (summary.failed > 0) return 'partial';
	return 'complete';
}

export function receiptVerdict(summary: EngineSummary): ReceiptVerdict {
	const outcome = receiptOutcome(summary);
	if (outcome === 'empty') {
		if (summary.skipped > 0) {
			return {
				outcome,
				word: 'Nothing to copy',
				sentence: `${plural(summary.skipped, 'file')} were skipped, so nothing was copied, verified or deleted.`
			};
		}
		return {
			outcome,
			word: 'Nothing to move',
			sentence: 'The plan named no files, so nothing was copied, verified or deleted.'
		};
	}
	if (outcome === 'failed') {
		return {
			outcome,
			word: 'Nothing transferred',
			sentence: `No file reached the drive. ${plural(summary.failed, 'phone copy', 'phone copies')} stayed where they were.`
		};
	}
	if (outcome === 'stopped') {
		const files = plural(summary.verified, 'file');
		const verb = summary.verified === 1 ? 'was' : 'were';
		return {
			outcome,
			word: 'Stopped',
			sentence: summary.stopped
				? `${summary.stopped} ${files} ${verb} verified on the drive before it stopped.`
				: `You stopped this run. ${files} reached the drive and ${verb} verified; the rest were not attempted.`
		};
	}
	if (outcome === 'partial') {
		return {
			outcome,
			word: 'Finished with failures',
			sentence: `${plural(summary.verified, 'file')} verified on the drive; ${plural(summary.failed, 'file')} did not make it, and each phone copy is untouched.`
		};
	}
	return {
		outcome,
		word: 'Complete',
		sentence: 'Everything that reached the drive was re-read and verified.'
	};
}

/**
 * `transferred + failed` is what makes "20 of 23" mean something; with no
 * failures there is no ratio to state.
 */
export function receiptHeadline(
	summary: EngineSummary,
	unit: RateUnit = "auto",
): ReceiptHeadline {
	const attempted = summary.transferred + summary.failed;
	const files =
		summary.failed > 0
			? `${summary.transferred} of ${attempted} files`
			: plural(summary.transferred, "file");
	const bytes = formatBytes(summary.bytesMoved);
	const duration = formatDuration(summary.durationMs / 1000);
	const rate = formatRate(summary.rateBps, unit);
	return {
		files,
		bytes,
		duration,
		rate,
		sentence: `${files} · ${bytes} · ${duration} · ${rate} average`,
	};
}

export interface ReceiptFailure {
	key: string;
	srcPath: string;
	name: string;
	reason: string;
	/** The exact command line to run in a terminal. Never a fake Retry button. */
	command: string;
}

/**
 * Release names carry spaces and brackets, so an unquoted `--show` value pastes
 * as four arguments and a glob.
 */
export function shellQuote(value: string): string {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The summary carries no device id, so it comes from the last listing and only
 * when exactly one is ready. Otherwise the command keeps a visible `<id>`
 * placeholder: running against the wrong phone is worse than not running.
 */
export function retryDeviceId(devices: DeviceInfo[]): string | null {
	const ready = devices.filter((device) => device.state === "device");
	return ready.length === 1 ? (ready[0] as DeviceInfo).id : null;
}

/**
 * The command that retries one failed file.
 *
 * `portage retry` is not built (see G7 in the plan), so the app does not
 * pretend to retry. It hands over the command instead.
 */
export function retryCommand(
	failure: { srcPath: string },
	deviceId: string | null,
): string {
	const device = deviceId ?? "<id>";
	return `portage pull --device ${device} --show ${shellQuote(baseName(failure.srcPath))}`;
}

export function receiptFailures(
	summary: EngineSummary,
	deviceId: string | null,
): ReceiptFailure[] {
	return summary.failures.map((failure) => ({
		key: failure.srcPath,
		srcPath: failure.srcPath,
		name: baseName(failure.srcPath),
		// The engine's sentence, verbatim. An empty one is rendered as "no reason
		// given" by the screen, never filled in here.
		reason: failure.reason.trim(),
		command: retryCommand(failure, deviceId),
	}));
}

/** The proof row: every counter the engine reports, under its own field. */
export interface ProofLine {
	/** The engine's `transferred`: files written to the drive. */
	written: number;
	verified: number;
	deleted: number;
	kept: number;
	failed: number;
	skipped: number;
}

export function proofLine(summary: EngineSummary): ProofLine {
	return {
		written: summary.transferred,
		verified: summary.verified,
		deleted: summary.deleted,
		kept: summary.kept,
		failed: summary.failed,
		skipped: summary.skipped,
	};
}

/** True when the run had nothing to move at all. */
export function nothingMoved(summary: EngineSummary): boolean {
	return summary.transferred === 0 && summary.bytesMoved === 0;
}

/** One sentence naming what the proof counters do and do not establish. */
export function proofSentence(summary: EngineSummary): string {
	if (summary.deleted > 0) {
		return `${plural(summary.deleted, "phone copy", "phone copies")} deleted after the drive copy was verified.`;
	}
	if (summary.kept > 0 && summary.verified > 0) {
		const copies = plural(summary.kept, "phone copy", "phone copies");
		return `Nothing was deleted from the phone: this run was copy-only, so ${copies} ${summary.kept === 1 ? "stays where it is" : "stay where they are"}.`;
	}
	if (summary.verified > 0) {
		return `Nothing was deleted from the phone. The ${plural(summary.verified, "verified copy", "verified copies")} are on the drive.`;
	}
	return "Nothing was verified, so nothing was deleted.";
}
