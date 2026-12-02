import crypto from "crypto";
import fs from "fs";
import path from "path";
import type {WeightedOutcomeRandomSource} from "../../pregenerated/WeightedOutcomeRandomSource.js";
import {buildWeightedOutcomeLibrary} from "../buildWeightedOutcomeLibrary.js";
import type {WeightedOutcome} from "../WeightedOutcome.js";
import {WEIGHTED_OUTCOME_LIBRARY_SCHEMA_VERSION, type WeightedOutcomeLibrary} from "../WeightedOutcomeLibrary.js";
import {compareIds} from "../internal/compareIds.js";
import {iterateOutcomesJsonl} from "./internal/iterateOutcomesJsonl.js";
import {findIndexEntryById, readAndVerifyOutcomeAtByteRange} from "./internal/readOutcomeAtByteRange.js";
import {selectIndexEntryByCumulativeWeight} from "./internal/selectIndexEntryByCumulativeWeight.js";
import {OutcomeLibraryFolderInvariantError} from "./OutcomeLibraryFolderInvariantError.js";

/** A mode index that parsed as JSON but cannot be trusted for a contained read. */
export class OutcomeLibraryFolderModeIndexInvalidError extends OutcomeLibraryFolderInvariantError {
    constructor(message: string) {
        super(message);
        this.name = "OutcomeLibraryFolderModeIndexInvalidError";
    }
}
import type {OutcomeLibraryFolderIndex} from "./OutcomeLibraryFolderIndex.js";
import {OUTCOME_LIBRARY_BUNDLE_MODE_INDEX_SCHEMA_VERSION, type OutcomeLibraryFolderIndexEntry, type OutcomeLibraryFolderModeIndex} from "./OutcomeLibraryFolderModeIndex.js";
import type {OutcomeLibraryFolderReading} from "./OutcomeLibraryFolderReading.js";


function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isSafeNonNegativeInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isValidSha256Hash(value: unknown): value is string {
    return typeof value === "string" && (/^sha256:[0-9a-f]{64}$/).test(value);
}

function invalidModeIndexReason(value: unknown, modeName: string, outcomesSize: number): string | undefined {
    if (!isRecord(value)) return "mode index must be a JSON object";
    if (value.schemaVersion !== OUTCOME_LIBRARY_BUNDLE_MODE_INDEX_SCHEMA_VERSION) return "unsupported mode-index schemaVersion";
    if (value.librarySchemaVersion !== WEIGHTED_OUTCOME_LIBRARY_SCHEMA_VERSION) return "unsupported library schemaVersion";
    if (value.modeName !== modeName) return `modeName must be "${modeName}"`;
    if (typeof value.libraryId !== "string" || value.libraryId.trim().length === 0) return "libraryId must be a non-empty string";
    if (!isValidSha256Hash(value.libraryHash)) return 'libraryHash must match "sha256:<64 hex chars>"';
    if (!isPositiveSafeInteger(value.outcomeCount)) return "outcomeCount must be a positive safe integer";
    if (!isPositiveSafeInteger(value.totalWeight)) return "totalWeight must be a positive safe integer";
    if (!Array.isArray(value.entries) || value.entries.length !== value.outcomeCount) return "entries must match outcomeCount";
    let totalWeight = 0;
    let previous: OutcomeLibraryFolderIndexEntry | undefined;
    for (const [position, raw] of value.entries.entries()) {
        if (!isRecord(raw)) return `entries[${position}] must be an object`;
        const entry = raw as unknown as OutcomeLibraryFolderIndexEntry;
        if (typeof entry.id !== "string" || entry.id.length === 0) return `entries[${position}] has an invalid id`;
        if (!isPositiveSafeInteger(entry.weight)) return `entries[${position}] has an invalid weight`;
        if (!isSafeNonNegativeInteger(entry.byteOffset) || !isPositiveSafeInteger(entry.byteLength)) return `entries[${position}] has an invalid byte range`;
        if (!isValidSha256Hash(entry.recordHash)) return `entries[${position}] has an invalid recordHash`;
        if (!Number.isSafeInteger(entry.byteOffset + entry.byteLength)) return `entries[${position}] byte range overflows`;
        if (previous !== undefined && compareIds(previous.id, entry.id) >= 0) return "entries must be uniquely sorted by id";
        if (position === 0 && entry.byteOffset !== 0) return "the first entry must start at byteOffset 0";
        if (previous !== undefined && entry.byteOffset !== previous.byteOffset + previous.byteLength + 1) return "entry byte ranges must be contiguous";
        if (entry.byteOffset + entry.byteLength + 1 > outcomesSize) return `entries[${position}] extends past the outcomes file`;
        totalWeight += entry.weight;
        if (!Number.isSafeInteger(totalWeight)) return "entry weights overflow";
        previous = entry;
    }
    if (totalWeight !== value.totalWeight) return "entries' weights do not sum to totalWeight";
    const last = value.entries[value.entries.length - 1] as OutcomeLibraryFolderIndexEntry;
    if (last.byteOffset + last.byteLength + 1 !== outcomesSize) return "entries must exactly cover the outcomes file";
    return undefined;
}

function isWeightedOutcomeShape(value: unknown): value is {id: string; weight: number; record: unknown} {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as {id?: unknown}).id === "string" &&
        typeof (value as {weight?: unknown}).weight === "number" &&
        typeof (value as {record?: unknown}).record === "object" &&
        (value as {record?: unknown}).record !== null
    );
}

// Reads a canonical outcome-library bundle back — see OutcomeLibraryFolderWriter for what it wrote. Assumes an
// already-valid bundle (see OutcomeLibraryFolderValidator for a bundle from an untrusted source) and throws
// (OutcomeLibraryFolderInvariantError, or whatever a malformed read naturally throws — a missing file, invalid
// JSON) rather than returning ValidationIssue[] — the same "assume already validated, fail fast on a genuine
// surprise" contract WeightedOutcomeSelector has toward WeightedOutcomeLibrary.
export class OutcomeLibraryFolderReader<T extends string | number = string> implements OutcomeLibraryFolderReading<T> {
    public async readIndex(libraryDir: string): Promise<OutcomeLibraryFolderIndex> {
        const raw = await fs.promises.readFile(path.join(libraryDir, "index.json"), "utf-8");
        return JSON.parse(raw) as OutcomeLibraryFolderIndex;
    }

    public async readModeIndex(libraryDir: string, modeName: string): Promise<OutcomeLibraryFolderModeIndex> {
        if (!(/^[A-Za-z0-9_-]+$/).test(modeName)) throw new OutcomeLibraryFolderInvariantError(`Invalid outcome-library mode name: ${JSON.stringify(modeName)}.`);
        const indexPath = path.join(libraryDir, `index_${modeName}.json`);
        await this.assertContainedRegularFile(libraryDir, indexPath, `mode "${modeName}"'s index`);
        const raw = await fs.promises.readFile(indexPath, "utf-8");
        const parsed: unknown = JSON.parse(raw);
        const outcomesFile = `outcomes_${modeName}.jsonl`;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || (parsed as {outcomesFile?: unknown}).outcomesFile !== outcomesFile) {
            throw new OutcomeLibraryFolderModeIndexInvalidError(
                `mode "${modeName}": its mode index's outcomesFile must be "${outcomesFile}"; absolute, nested or escaping paths are refused.`,
            );
        }
        const outcomesPath = path.join(libraryDir, outcomesFile);
        await this.assertContainedRegularFile(libraryDir, outcomesPath, `mode "${modeName}"'s outcomes file`);
        const outcomesSize = (await fs.promises.stat(outcomesPath)).size;
        const invalidReason = invalidModeIndexReason(parsed, modeName, outcomesSize);
        if (invalidReason !== undefined) throw new OutcomeLibraryFolderModeIndexInvalidError(`mode "${modeName}": ${invalidReason}.`);
        return parsed as OutcomeLibraryFolderModeIndex;
    }

    public async *iterateModeOutcomes(libraryDir: string, modeName: string): AsyncIterable<WeightedOutcome<T>> {
        const index = await this.readModeIndex(libraryDir, modeName);
        const outcomesPath = path.join(libraryDir, index.outcomesFile);
        const libraryHash = crypto.createHash("sha256");
        libraryHash.update(`{"libraryId":${JSON.stringify(index.libraryId)},"outcomes":[`);
        let entryPosition = 0;
        let totalWeight = 0;
        for await (const line of iterateOutcomesJsonl(outcomesPath)) {
            if (line.status !== "ok") {
                throw new OutcomeLibraryFolderInvariantError(
                    `mode "${modeName}": outcomes line ${line.position} is not valid JSON (${line.error}). Validate the bundle first (OutcomeLibraryFolderValidator) before reading it this way.`,
                );
            }
            if (!isWeightedOutcomeShape(line.value)) {
                throw new OutcomeLibraryFolderInvariantError(
                    `mode "${modeName}": outcomes line ${line.position} is not {id, weight, record}. Validate the bundle first (OutcomeLibraryFolderValidator) before reading it this way.`,
                );
            }
            const outcome = line.value as unknown as WeightedOutcome<T>;
            const entry = index.entries[entryPosition];
            const raw = Buffer.from(line.raw, "utf-8");
            const recordHash = `sha256:${crypto.createHash("sha256").update(raw).digest("hex")}`;
            if (
                entry === undefined ||
                entry.id !== outcome.id ||
                entry.weight !== outcome.weight ||
                entry.byteOffset !== line.byteOffset ||
                entry.byteLength !== raw.byteLength ||
                entry.recordHash !== recordHash
            ) {
                throw new OutcomeLibraryFolderInvariantError(
                    `mode "${modeName}": outcome "${outcome.id}" no longer matches its original index entry. Refusing to reuse a corrupted retained mode.`,
                );
            }
            if (entryPosition > 0) libraryHash.update(",");
            libraryHash.update(raw);
            entryPosition++;
            totalWeight += outcome.weight;
            yield outcome;
        }
        libraryHash.update(`],"schemaVersion":${JSON.stringify(index.librarySchemaVersion)}}`);
        const computedLibraryHash = `sha256:${libraryHash.digest("hex")}`;
        if (entryPosition !== index.outcomeCount || totalWeight !== index.totalWeight || computedLibraryHash !== index.libraryHash) {
            throw new OutcomeLibraryFolderInvariantError(
                `mode "${modeName}": retained outcomes do not match the original index count, weight, or library hash. Refusing to reuse a corrupted mode.`,
            );
        }
    }

    public async readOutcomeById(libraryDir: string, modeName: string, id: string): Promise<WeightedOutcome<T> | undefined> {
        const index = await this.readModeIndex(libraryDir, modeName);
        const entry = findIndexEntryById(index.entries, id);
        if (entry === undefined) {
            return undefined;
        }
        const outcomesPath = path.join(libraryDir, index.outcomesFile);
        return readAndVerifyOutcomeAtByteRange<T>(modeName, outcomesPath, entry);
    }

    public async drawOutcome(libraryDir: string, modeName: string, randomSource: WeightedOutcomeRandomSource): Promise<WeightedOutcome<T>> {
        const index = await this.readModeIndex(libraryDir, modeName);
        const winningEntry = selectIndexEntryByCumulativeWeight(modeName, index.entries, randomSource);
        const outcomesPath = path.join(libraryDir, index.outcomesFile);
        return readAndVerifyOutcomeAtByteRange<T>(modeName, outcomesPath, winningEntry);
    }

    public async readLibrary(libraryDir: string, modeName: string): Promise<WeightedOutcomeLibrary<T>> {
        const index = await this.readModeIndex(libraryDir, modeName);
        const outcomes: WeightedOutcome<T>[] = [];
        for await (const outcome of this.iterateModeOutcomes(libraryDir, modeName)) {
            outcomes.push(outcome);
        }
        return buildWeightedOutcomeLibrary<T>({libraryId: index.libraryId, outcomes, schemaVersion: index.librarySchemaVersion});
    }

    // Execution paths must fail closed on a symlinked attachment: a regular filename can still be a
    // link to a file outside the bundle, which the lexical outcomesFile check alone cannot see.
    private async assertContainedRegularFile(libraryDir: string, filePath: string, description: string): Promise<void> {
        const [realDir, stat] = await Promise.all([fs.promises.realpath(libraryDir), fs.promises.lstat(filePath)]);
        if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new OutcomeLibraryFolderModeIndexInvalidError(`${description} must be a regular file, not a symlink.`);
        }
        const realFile = await fs.promises.realpath(filePath);
        if (path.dirname(realFile) !== realDir) {
            throw new OutcomeLibraryFolderModeIndexInvalidError(`${description} resolves outside the outcome-library bundle.`);
        }
    }
}
