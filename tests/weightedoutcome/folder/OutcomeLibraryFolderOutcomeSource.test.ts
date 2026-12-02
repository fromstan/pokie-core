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

    it.each([
        ["game identity", (index: {game: {id: string}}) => {
            index.game.id = "forged-game";
        }],
        ["mode stake", (index: {modes: {stake: number}[]}) => {
            index.modes[0].stake = 999;
        }],
        ["generator identity", (index: {modes: {generator?: unknown}[]}) => {
            index.modes[0].generator = {
                algorithm: "forged", strategy: "exact", totalOutcomeSpaceSize: 1, sampledRawCount: 1,
                pokieVersion: "1.0.0", game: {id: "forged-game", name: "Forged", version: "9.9.9"},
                maxExactOutcomeSpaceSize: 1, generatedAt: new Date(0).toISOString(),
            };
        }],
    ])("refuses a forged manifest %s before returning an outcome", async (_label, mutate) => {
        const indexPath = path.join(outDir, "index.json");
        const index = JSON.parse(fs.readFileSync(indexPath, "utf-8")) as Record<string, unknown>;
        mutate(index as never);
        fs.writeFileSync(indexPath, JSON.stringify(index));
        const source = new OutcomeLibraryFolderOutcomeSource(outDir, "base");

        await expect(source.drawOutcome(new SeededWeightedOutcomeRandomSource("forged")))
            .rejects.toBeInstanceOf(PreGeneratedOutcomeSourceConflictError);
    });

    it.each([
        ["libraryHash", (index: {libraryHash: string}) => {
            index.libraryHash = `sha256:${"0".repeat(64)}`;
        }],
        ["libraryId", (index: {libraryId: string}) => {
            index.libraryId = "forged-lib";
        }],
    ])("refuses a mode index whose %s disagrees with the manifest", async (_label, mutate) => {
        const indexPath = path.join(outDir, "index_base.json");
        const index = JSON.parse(fs.readFileSync(indexPath, "utf-8")) as Record<string, unknown>;
        mutate(index as never);
        fs.writeFileSync(indexPath, JSON.stringify(index));
        const source = new OutcomeLibraryFolderOutcomeSource(outDir, "base");

        await expect(source.drawOutcome(new SeededWeightedOutcomeRandomSource("forged")))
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
