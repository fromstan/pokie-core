import fs from "fs";
import os from "os";
import path from "path";
import {
    OutcomeLibraryFolderOutcomeSource,
    OutcomeLibraryFolderReader,
    OutcomeLibraryFolderWriter,
    PreGeneratedOutcomeSourceConflictError,
    SeededWeightedOutcomeRandomSource,
} from "@fromstan/pokie-core";
import {buildOutcomeLibraryFolderModeInput} from "./OutcomeLibraryFolderTestFixtures.js";

class CountingReader extends OutcomeLibraryFolderReader {
    public reads = 0;

    public override readModeIndex(libraryDir: string, modeName: string) {
        this.reads += 1;
        return super.readModeIndex(libraryDir, modeName);
    }
}

describe("OutcomeLibraryFolderOutcomeSource", () => {
    let outDir: string;

    beforeEach(async () => {
        outDir = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-outcome-source-cache-test-"));
        fs.rmdirSync(outDir);
        await new OutcomeLibraryFolderWriter("1.3.0").writeToDirectory(
            [buildOutcomeLibraryFolderModeInput("base", "base-lib")],
            outDir,
        );
    });

    afterEach(() => {
        fs.rmSync(outDir, {recursive: true, force: true});
    });

    it("refuses an unsafe mode name before any filesystem access", () => {
        expect(() => new OutcomeLibraryFolderOutcomeSource(outDir, "../../../escape")).toThrow(/Invalid outcome-library mode name/);
    });

    it("turns a truncated outcome record into a source conflict, not a raw JSON error", async () => {
        const source = new OutcomeLibraryFolderOutcomeSource(outDir, "base");
        fs.truncateSync(path.join(outDir, "outcomes_base.jsonl"), 5);

        await expect(source.drawOutcome(new SeededWeightedOutcomeRandomSource("truncated")))
            .rejects.toBeInstanceOf(PreGeneratedOutcomeSourceConflictError);
    });

    it("turns a missing outcomes file into a source conflict", async () => {
        const source = new OutcomeLibraryFolderOutcomeSource(outDir, "base");
        fs.rmSync(path.join(outDir, "outcomes_base.jsonl"));

        await expect(source.drawOutcome(new SeededWeightedOutcomeRandomSource("missing")))
            .rejects.toBeInstanceOf(PreGeneratedOutcomeSourceConflictError);
    });

    it("turns a corrupt mode index into a source conflict", async () => {
        const source = new OutcomeLibraryFolderOutcomeSource(outDir, "base");
        fs.writeFileSync(path.join(outDir, "index_base.json"), "{bad");

        await expect(source.drawOutcome(new SeededWeightedOutcomeRandomSource("index")))
            .rejects.toBeInstanceOf(PreGeneratedOutcomeSourceConflictError);
    });

    it("reuses a parsed mode index across draws and observes an atomic index replacement", async () => {
        const reader = new CountingReader();
        const source = new OutcomeLibraryFolderOutcomeSource(outDir, "base", reader);

        for (let index = 0; index < 4; index += 1) {
            const drawn = await source.drawOutcome(new SeededWeightedOutcomeRandomSource(`draw-${index}`));
            expect(drawn.libraryId).toBe("base-lib");
            expect(drawn.outcome.id).toBeDefined();
        }
        expect(reader.reads).toBe(1);

        // An atomic rewrite changes inode and/or mtime; the next draw must re-read the index.
        const indexPath = path.join(outDir, "index_base.json");
        const replacement = `${indexPath}.replacement`;
        fs.writeFileSync(replacement, fs.readFileSync(indexPath));
        fs.renameSync(replacement, indexPath);

        await source.drawOutcome(new SeededWeightedOutcomeRandomSource("after-rebuild"));
        expect(reader.reads).toBe(2);
    });
});
