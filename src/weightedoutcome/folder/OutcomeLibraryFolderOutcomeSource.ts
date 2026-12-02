import fs from "fs";
import path from "path";
import {PreGeneratedOutcomeSourceConflictError} from "../../pregenerated/PreGeneratedOutcomeSourceConflictError.js";
import type {PreGeneratedOutcomeSelection} from "../../pregenerated/PreGeneratedOutcomeSelection.js";
import type {PreGeneratedOutcomeSourcing} from "../../pregenerated/PreGeneratedOutcomeSourcing.js";
import type {WeightedOutcomeRandomSource} from "../../pregenerated/WeightedOutcomeRandomSource.js";
import {readAndVerifyOutcomeAtByteRange} from "./internal/readOutcomeAtByteRange.js";
import {selectIndexEntryByCumulativeWeight} from "./internal/selectIndexEntryByCumulativeWeight.js";
import {OutcomeLibraryFolderInvariantError} from "./OutcomeLibraryFolderInvariantError.js";
import {OutcomeLibraryFolderReader} from "./OutcomeLibraryFolderReader.js";
import type {OutcomeLibraryFolderReading} from "./OutcomeLibraryFolderReading.js";

// The pre-generated runtime's own integration point into a canonical outcome-library bundle: a single mode's
// worth of weighted-draw capability, bound once to a (libraryDir, modeName) pair, without ever requiring a full
// WeightedOutcomeLibrary in memory or calling readLibrary(). Implements PreGeneratedOutcomeSourcing directly
// (rather than OutcomeLibraryFolderReading's own drawOutcome(), which only returns the bare outcome) so every
// draw reads this mode's own small index_<modeName>.json exactly once — never a separate read for identity and
// another for selection — and returns libraryId/libraryHash/totalWeight/outcome together, all from that same
// single read. This is what lets PreGeneratedSpinCommandHandler's own session-identity check relate to the exact
// index version a draw was made against: if the bundle is rebuilt between one draw and the next, the *next*
// draw's own atomic result reflects that immediately, rather than a stale identity fetched independently.
type CachedModeIndex = {
    readonly device: bigint;
    readonly inode: bigint;
    readonly size: bigint;
    readonly mtimeNs: bigint;
    readonly index: import("./OutcomeLibraryFolderModeIndex.js").OutcomeLibraryFolderModeIndex;
};

export class OutcomeLibraryFolderOutcomeSource<T extends string | number = string> implements PreGeneratedOutcomeSourcing<T> {
    private readonly libraryDir: string;
    private readonly modeName: string;
    private readonly reader: OutcomeLibraryFolderReading<T>;
    private cachedIndex?: CachedModeIndex;
    private cachedManifest?: {
        readonly device: bigint;
        readonly inode: bigint;
        readonly size: bigint;
        readonly mtimeNs: bigint;
        readonly mode: import("./OutcomeLibraryFolderIndex.js").OutcomeLibraryFolderIndexModeEntry | undefined;
        readonly game: import("./OutcomeLibraryFolderIndex.js").OutcomeLibraryFolderIndex["game"];
    };

    constructor(libraryDir: string, modeName: string, reader: OutcomeLibraryFolderReading<T> = new OutcomeLibraryFolderReader<T>()) {
        if (!(/^[A-Za-z0-9_-]+$/).test(modeName)) throw new Error(`Invalid outcome-library mode name: ${JSON.stringify(modeName)}.`);
        this.libraryDir = libraryDir;
        this.modeName = modeName;
        this.reader = reader;
    }

    public async drawOutcome(randomSource: WeightedOutcomeRandomSource): Promise<PreGeneratedOutcomeSelection<T>> {
        const index = await this.readModeIndexCached();
        const winningEntry = selectIndexEntryByCumulativeWeight(this.modeName, index.entries, randomSource);
        const outcomesPath = path.join(this.libraryDir, index.outcomesFile);

        let outcome;
        try {
            outcome = readAndVerifyOutcomeAtByteRange<T>(this.modeName, outcomesPath, winningEntry);
        } catch (error) {
            // A drifted id/weight/recordHash at this exact byte range means the outcomes file changed since
            // this call's own index read — e.g. the bundle was rebuilt mid-draw, or a hand-tampered record —
            // never a bug in this class itself. Translated into the general PreGeneratedOutcomeSourcing
            // contract's own conflict type, so PreGeneratedSpinCommandHandler can react to it uniformly
            // regardless of which kind of source produced it.
            if (error instanceof OutcomeLibraryFolderInvariantError) {
                throw new PreGeneratedOutcomeSourceConflictError(error.message);
            }
            throw error;
        }

        const manifest = await this.readManifest();
        if (manifest.mode === undefined) throw new PreGeneratedOutcomeSourceConflictError(
            `mode "${this.modeName}" is no longer present in the bundle manifest.`,
        );
        if (manifest.mode.libraryId !== index.libraryId || manifest.mode.libraryHash !== index.libraryHash ||
            manifest.mode.outcomeCount !== index.outcomeCount || manifest.mode.totalWeight !== index.totalWeight) {
            throw new PreGeneratedOutcomeSourceConflictError(
                `mode "${this.modeName}"'s own index identity/counts disagree with the bundle manifest.`,
            );
        }
        const origin = outcome.record.origin;
        if (origin.game.id !== manifest.game.id || origin.game.version !== manifest.game.version) {
            throw new PreGeneratedOutcomeSourceConflictError(
                `mode "${this.modeName}" draws outcomes for game ${origin.game.id}@${origin.game.version}, but its bundle manifest declares ` +
                `${manifest.game.id}@${manifest.game.version}.`,
            );
        }
        if (outcome.record.stake !== manifest.mode.stake) {
            throw new PreGeneratedOutcomeSourceConflictError(
                `mode "${this.modeName}" draws outcomes with stake ${outcome.record.stake}, but its bundle manifest declares ${manifest.mode.stake}.`,
            );
        }
        if (manifest.mode.generator !== undefined && (manifest.mode.generator.game.id !== origin.game.id ||
            manifest.mode.generator.game.version !== origin.game.version ||
            (manifest.mode.generator.configHash !== undefined && manifest.mode.generator.configHash !== origin.configHash))) {
            throw new PreGeneratedOutcomeSourceConflictError(
                `mode "${this.modeName}" has generator provenance that contradicts its outcomes' origin.`,
            );
        }
        return {libraryId: index.libraryId, libraryHash: index.libraryHash, totalWeight: index.totalWeight, outcome};
    }

    private async readManifest(): Promise<{mode: import("./OutcomeLibraryFolderIndex.js").OutcomeLibraryFolderIndexModeEntry | undefined;
        game: import("./OutcomeLibraryFolderIndex.js").OutcomeLibraryFolderIndex["game"]}> {
        const indexPath = path.join(this.libraryDir, "index.json");
        let stat;
        try {
            stat = await fs.promises.stat(indexPath, {bigint: true});
        } catch (error) {
            throw new PreGeneratedOutcomeSourceConflictError(
                `the bundle manifest could not be read (${error instanceof Error ? error.message : String(error)}).`,
            );
        }
        const cached = this.cachedManifest;
        if (cached !== undefined && cached.device === stat.dev && cached.inode === stat.ino &&
            cached.size === stat.size && cached.mtimeNs === stat.mtimeNs) {
            return cached;
        }
        let manifest;
        try {
            manifest = await this.reader.readIndex(this.libraryDir);
        } catch (error) {
            throw new PreGeneratedOutcomeSourceConflictError(
                `the bundle manifest is invalid (${error instanceof Error ? error.message : String(error)}).`,
            );
        }
        const mode = manifest.modes.find(entry => entry.modeName === this.modeName);
        this.cachedManifest = {device: stat.dev, inode: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, mode, game: manifest.game};
        return this.cachedManifest;
    }

    // A batch simulation draws thousands of outcomes from the same immutable bundle. Re-reading and
    // parsing a multi-megabyte mode index on every draw made simulation cost scale with library size
    // (tens of seconds for a 16k-outcome library) instead of with the number of draws. The index is
    // still checked against its file identity on every call, so an atomic rebuild is observed on the
    // next draw; only an in-place rewrite that preserves device/inode/size/mtimeNs could evade this
    // cheap check, and the per-outcome recordHash verification above still catches a changed record.
    private async readModeIndexCached(): Promise<import("./OutcomeLibraryFolderModeIndex.js").OutcomeLibraryFolderModeIndex> {
        const indexPath = path.join(this.libraryDir, `index_${this.modeName}.json`);
        let stat;
        try {
            stat = await fs.promises.stat(indexPath, {bigint: true});
        } catch (error) {
            throw new PreGeneratedOutcomeSourceConflictError(
                `mode "${this.modeName}": its index could not be read (${error instanceof Error ? error.message : String(error)}); the bundle has changed since this session began.`,
            );
        }
        const cached = this.cachedIndex;
        if (cached !== undefined && cached.device === stat.dev && cached.inode === stat.ino &&
            cached.size === stat.size && cached.mtimeNs === stat.mtimeNs) {
            return cached.index;
        }
        let index;
        try {
            index = await this.reader.readModeIndex(this.libraryDir, this.modeName);
        } catch (error) {
            if (error instanceof PreGeneratedOutcomeSourceConflictError) throw error;
            throw new PreGeneratedOutcomeSourceConflictError(
                `mode "${this.modeName}": its index is invalid (${error instanceof Error ? error.message : String(error)}); the bundle has changed since this session began.`,
            );
        }
        this.cachedIndex = {device: stat.dev, inode: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, index};
        return index;
    }
}
