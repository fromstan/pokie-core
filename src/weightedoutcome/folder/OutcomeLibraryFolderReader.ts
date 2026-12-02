import crypto from "crypto";
import fs from "fs";
import path from "path";
import type {WeightedOutcomeRandomSource} from "../../pregenerated/WeightedOutcomeRandomSource.js";
import {buildWeightedOutcomeLibrary} from "../buildWeightedOutcomeLibrary.js";
import type {WeightedOutcome} from "../WeightedOutcome.js";
import type {WeightedOutcomeLibrary} from "../WeightedOutcomeLibrary.js";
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
import type {OutcomeLibraryFolderModeIndex} from "./OutcomeLibraryFolderModeIndex.js";
import type {OutcomeLibraryFolderReading} from "./OutcomeLibraryFolderReading.js";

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
        await this.assertContainedRegularFile(libraryDir, path.join(libraryDir, outcomesFile), `mode "${modeName}"'s outcomes file`);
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
