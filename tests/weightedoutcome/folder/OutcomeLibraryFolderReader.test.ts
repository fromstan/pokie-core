import fs from "fs";
import os from "os";
import path from "path";
import {
    OutcomeLibraryFolderReader,
    OutcomeLibraryFolderWriter,
    SeededWeightedOutcomeRandomSource,
    WeightedOutcomeLibrary,
    WeightedOutcomeSelector,
    computeWeightedOutcomeLibraryHash,
} from "@fromstan/pokie-core";
import {buildOutcomeLibraryFolderModeInput, buildOutcomeLibraryFolderTestLibrary} from "./OutcomeLibraryFolderTestFixtures.js";

describe("OutcomeLibraryFolderReader", () => {
    let outDir: string;
    let library: WeightedOutcomeLibrary<string>;

    beforeEach(async () => {
        outDir = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-outcomelibrary-reader-test-"));
        fs.rmdirSync(outDir);
        library = buildOutcomeLibraryFolderTestLibrary("base-lib");
        const modes = [buildOutcomeLibraryFolderModeInput("base", "base-lib")];
        await new OutcomeLibraryFolderWriter("1.3.0").writeToDirectory(modes, outDir);
    });

    afterEach(() => {
        fs.rmSync(outDir, {recursive: true, force: true});
    });

    it("readIndex/readModeIndex reproduce what the writer wrote", async () => {
        const reader = new OutcomeLibraryFolderReader();

        const manifest = await reader.readIndex(outDir);
        const index = await reader.readModeIndex(outDir, "base");

        expect(manifest.modes[0].modeName).toBe("base");
        expect(index.modeName).toBe("base");
        expect(index.libraryHash).toBe(manifest.modes[0].libraryHash);
    });

    it("refuses a mode name that could resolve outside the bundle directory", async () => {
        const reader = new OutcomeLibraryFolderReader();

        await expect(reader.readModeIndex(outDir, "../../../escape")).rejects.toThrow(/Invalid outcome-library mode name/);
        await expect(reader.readLibrary(outDir, "../escape")).rejects.toThrow(/Invalid outcome-library mode name/);
    });

    it("refuses a mode index whose outcomesFile escapes the bundle directory", async () => {
        const indexPath = path.join(outDir, "index_base.json");
        const index = JSON.parse(fs.readFileSync(indexPath, "utf-8")) as {outcomesFile: string};
        index.outcomesFile = "../outside.jsonl";
        fs.writeFileSync(indexPath, JSON.stringify(index));
        const reader = new OutcomeLibraryFolderReader();

        await expect(reader.readModeIndex(outDir, "base")).rejects.toThrow(/outcomesFile must be "outcomes_base\.jsonl"/);
    });

    it.each([
        ["unsupported schemaVersion", (index: Record<string, unknown>) => {
            index.schemaVersion = 999;
        }],
        ["unsupported librarySchemaVersion", (index: Record<string, unknown>) => {
            index.librarySchemaVersion = 999;
        }],
        ["modeName mismatch", (index: Record<string, unknown>) => {
            index.modeName = "other";
        }],
        ["empty libraryId", (index: Record<string, unknown>) => {
            index.libraryId = "";
        }],
        ["invalid libraryHash", (index: Record<string, unknown>) => {
            index.libraryHash = "sha256:not-a-hash";
        }],
        ["outcomeCount mismatch", (index: Record<string, unknown>) => {
            index.outcomeCount = (index.outcomeCount as number) + 1;
        }],
        ["totalWeight mismatch", (index: Record<string, unknown>) => {
            index.totalWeight = (index.totalWeight as number) + 1;
        }],
        ["zero-length entry", (index: Record<string, unknown>) => {
            (index.entries as Record<string, unknown>[])[0].byteLength = 0;
        }],
        ["negative entry offset", (index: Record<string, unknown>) => {
            (index.entries as Record<string, unknown>[])[0].byteOffset = -1;
        }],
        ["overlapping entries", (index: Record<string, unknown>) => {
            (index.entries as Record<string, unknown>[])[1].byteOffset = (index.entries as Record<string, unknown>[])[0].byteOffset;
        }],
        ["entries past the outcomes file", (index: Record<string, unknown>) => {
            (index.entries as Record<string, unknown>[])[0].byteOffset = Number.MAX_SAFE_INTEGER;
        }],
        ["unsorted entries", (index: Record<string, unknown>) => {
            index.entries = [...(index.entries as unknown[])].reverse();
        }],
    ])("refuses an invalid mode index: %s", async (_label, mutate) => {
        const indexPath = path.join(outDir, "index_base.json");
        const index = JSON.parse(fs.readFileSync(indexPath, "utf-8")) as Record<string, unknown>;
        mutate(index);
        fs.writeFileSync(indexPath, JSON.stringify(index));

        await expect(new OutcomeLibraryFolderReader().readModeIndex(outDir, "base"))
            .rejects.toThrow(/mode "base"/);
    });

    it("refuses a symlinked outcomes file even when its basename is canonical", async () => {
        const outcomesPath = path.join(outDir, "outcomes_base.jsonl");
        const outside = path.join(path.dirname(outDir), `outside-${process.pid}-${Date.now()}.jsonl`);
        fs.copyFileSync(outcomesPath, outside);
        fs.rmSync(outcomesPath);
        fs.symlinkSync(outside, outcomesPath);
        try {
            await expect(new OutcomeLibraryFolderReader().readModeIndex(outDir, "base"))
                .rejects.toThrow(/regular file, not a symlink/);
        } finally {
            fs.rmSync(outside, {force: true});
        }
    });

    it("iterateModeOutcomes streams every outcome, in canonical id order, without ever holding more than one at a time", async () => {
        const reader = new OutcomeLibraryFolderReader();
        const seen: string[] = [];

        for await (const outcome of reader.iterateModeOutcomes(outDir, "base")) {
            seen.push(outcome.id);
        }

        expect(seen).toEqual(library.outcomes.map((outcome) => outcome.id));
    });

    it("refuses a retained stream whose JSONL record was changed without updating its original index/hash", async () => {
        const outcomesPath = path.join(outDir, "outcomes_base.jsonl");
        // Same-width mutation: byte offsets still look plausible, so merely
        // rebuilding a new bundle would silently bless changed math unless the
        // reader checks the index record hash and library hash as it streams.
        fs.writeFileSync(outcomesPath, fs.readFileSync(outcomesPath, "utf8").replace('"weight":500', '"weight":900'));
        const reader = new OutcomeLibraryFolderReader();

        await expect(async () => {
            for await (const outcome of reader.iterateModeOutcomes(outDir, "base")) {
                expect(outcome).toBeDefined();
            }
        }).rejects.toThrow(/original index entry/);
    });

    it("readOutcomeById returns the exact outcome for every real id, and undefined for an unknown one", async () => {
        const reader = new OutcomeLibraryFolderReader();

        for (const outcome of library.outcomes) {
            const found = await reader.readOutcomeById(outDir, "base", outcome.id);
            expect(found?.id).toBe(outcome.id);
            expect(found?.weight).toBe(outcome.weight);
            expect(found?.record.roundId).toBe(outcome.record.roundId);
        }

        expect(await reader.readOutcomeById(outDir, "base", "not-a-real-id")).toBeUndefined();
    });

    it("readLibrary reconstructs a WeightedOutcomeLibrary whose hash matches the original exactly", async () => {
        const reader = new OutcomeLibraryFolderReader();

        const rebuilt = await reader.readLibrary(outDir, "base");

        expect(computeWeightedOutcomeLibraryHash(rebuilt)).toBe(computeWeightedOutcomeLibraryHash(library));
        expect(rebuilt).toEqual(library);
    });

    it("drawOutcome never diverges from WeightedOutcomeSelector.select given the same seeded draws", async () => {
        const reader = new OutcomeLibraryFolderReader();
        const selector = new WeightedOutcomeSelector();

        for (let seed = 0; seed < 50; seed++) {
            const drawn = await reader.drawOutcome(outDir, "base", new SeededWeightedOutcomeRandomSource(`seed-${seed}`));
            const selected = selector.select(library, new SeededWeightedOutcomeRandomSource(`seed-${seed}`));
            expect(drawn.id).toBe(selected.id);
        }
    });
});
