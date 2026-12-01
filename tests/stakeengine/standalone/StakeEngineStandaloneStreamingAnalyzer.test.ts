import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {StakeEngineOutcomeSourceReader, StakeEngineStandaloneAnalyzer, StakeEngineStandaloneStreamingAnalyzer} from "@fromstan/pokie-core";

type FixtureOutcome = {
    readonly id: number;
    readonly weight: number;
    readonly payoutMultiplier: number;
    readonly events: readonly {readonly index: number; readonly type: string; readonly amount?: number}[];
};

const OUTCOMES: readonly FixtureOutcome[] = [
    {id: 0, weight: 970, payoutMultiplier: 0, events: [{index: 0, type: "reveal"}, {index: 1, type: "finalWin", amount: 0}]},
    {id: 1, weight: 25, payoutMultiplier: 200, events: [{index: 0, type: "reveal"}, {index: 1, type: "win", amount: 200}, {index: 2, type: "finalWin", amount: 200}]},
    {id: 2, weight: 5, payoutMultiplier: 500, events: [{index: 0, type: "reveal"}, {index: 1, type: "freeGamesTriggered"}, {index: 2, type: "win", amount: 500}, {index: 3, type: "finalWin", amount: 500}]},
];

function writeFixture(root: string, options: {readonly csv?: readonly string[]; readonly books?: readonly (FixtureOutcome | string)[]; readonly index?: unknown; readonly newline?: "\n" | "\r\n"} = {}): void {
    fs.mkdirSync(root, {recursive: true});
    const csv = options.csv ?? OUTCOMES.map((outcome) => `${outcome.id},${outcome.weight},${outcome.payoutMultiplier}`);
    const books = options.books ?? OUTCOMES;
    const index = options.index ?? {modes: [{name: "base", cost: 1, events: "books_base.jsonl.zst", weights: "lookup_base.csv"}]};
    const newline = options.newline ?? "\n";
    fs.writeFileSync(path.join(root, "index.json"), JSON.stringify(index));
    fs.writeFileSync(path.join(root, "lookup_base.csv"), `${csv.join(newline)}${newline}`);
    const lines = books.map((book) => (typeof book === "string" ? book : JSON.stringify(book)));
    fs.writeFileSync(path.join(root, "books_base.jsonl.zst"), zlib.zstdCompressSync(Buffer.from(`${lines.join(newline)}${newline}`, "utf-8")));
}

describe("StakeEngineStandaloneStreamingAnalyzer", () => {
    let root: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-stake-streaming-"));
    });

    afterEach(() => {
        fs.rmSync(root, {recursive: true, force: true});
    });

    it("emits exactly the same analysis as the materializing reader + analyzer pair", async () => {
        writeFixture(root);
        const expected = new StakeEngineStandaloneAnalyzer().analyze(await new StakeEngineOutcomeSourceReader().readFromDirectory(root));
        const result = await new StakeEngineOutcomeSourceReader().analyzeFromDirectory(root);

        expect(result.issues).toEqual([]);
        expect(result.analysis).toEqual(expected);
        expect(result.analysis?.modes[0]).toMatchObject({
            modeName: "base",
            outcomeCount: 3,
            totalWeight: 1000,
            maxPayoutMultiplier: 500,
            nonInvertibleRatioCount: 0,
        });
    });

    it("accepts CRLF lookup CSV and books consistently on both reader paths", async () => {
        writeFixture(root, {newline: "\r\n"});
        const materialized = await new StakeEngineOutcomeSourceReader().readFromDirectory(root);
        expect(materialized.issues.filter((issue) => issue.severity === "error")).toEqual([]);
        expect(materialized.modes).toHaveLength(1);
        expect(materialized.modes[0].outcomes).toHaveLength(OUTCOMES.length);

        const streamed = await new StakeEngineOutcomeSourceReader().analyzeFromDirectory(root);
        expect(streamed.issues).toEqual([]);
        expect(streamed.analysis).toEqual(new StakeEngineStandaloneAnalyzer().analyze(materialized));
    });

    it("streams through the public analyzer directly without constructing an outcome array", async () => {
        writeFixture(root);
        const result = await new StakeEngineStandaloneStreamingAnalyzer().analyzeFromDirectory(root);
        expect(result.issues).toEqual([]);
        expect(result.analysis?.modes[0].rtp).toBeCloseTo(0.075, 10);
        expect(result.analysis?.modes[0].eventClassificationBreakdown).toEqual(
            expect.arrayContaining([
                expect.objectContaining({category: "reveal", occurrenceFrequency: 1}),
                expect.objectContaining({category: "win", occurrenceFrequency: 0.03}),
                expect.objectContaining({category: "feature", occurrenceFrequency: 0.005}),
            ]),
        );
    });

    it("keeps the all-or-nothing contract and reports id/payout cross-check errors", async () => {
        writeFixture(root, {
            csv: ["0,1,0", "1,1,200"],
            books: [OUTCOMES[0], {...OUTCOMES[2], payoutMultiplier: 500}],
        });

        const result = await new StakeEngineOutcomeSourceReader().analyzeFromDirectory(root);

        expect(result.analysis).toBeUndefined();
        expect(result.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
            "stakeengine-standalone-csv-books-id-set-mismatch",
        ]));
    });

    it("reports malformed JSONL and missing mode files without throwing", async () => {
        writeFixture(root, {books: [OUTCOMES[0], "{not json", OUTCOMES[2]]});
        const malformed = await new StakeEngineOutcomeSourceReader().analyzeFromDirectory(root);
        expect(malformed.analysis).toBeUndefined();
        expect(malformed.issues.map((issue) => issue.code)).toContain("stakeengine-standalone-books-invalid-json-line");

        fs.rmSync(path.join(root, "lookup_base.csv"));
        const missing = await new StakeEngineOutcomeSourceReader().analyzeFromDirectory(root);
        expect(missing.analysis).toBeUndefined();
        expect(missing.issues.map((issue) => issue.code)).toContain("stakeengine-standalone-csv-missing");
    });

    it("rejects unsafe filenames and malformed index JSON before opening any mode file", async () => {
        writeFixture(root, {index: {modes: [{name: "base", cost: 1, events: "../books.jsonl.zst", weights: "lookup_base.csv"}]}});
        const unsafe = await new StakeEngineOutcomeSourceReader().analyzeFromDirectory(root);
        expect(unsafe.analysis).toBeUndefined();
        expect(unsafe.issues.map((issue) => issue.code)).toContain("stakeengine-standalone-mode-filename-unsafe");

        fs.writeFileSync(path.join(root, "index.json"), "{not json");
        const malformed = await new StakeEngineOutcomeSourceReader().analyzeFromDirectory(root);
        expect(malformed.analysis).toBeUndefined();
        expect(malformed.issues.map((issue) => issue.code)).toContain("stakeengine-standalone-index-invalid-json");
    });

    it("reports a missing or JSON-null index without throwing", async () => {
        writeFixture(root);
        fs.rmSync(path.join(root, "index.json"));
        const missing = await new StakeEngineOutcomeSourceReader().analyzeFromDirectory(root);
        expect(missing.analysis).toBeUndefined();
        expect(missing.issues.map((issue) => issue.code)).toContain("stakeengine-standalone-index-missing");

        fs.writeFileSync(path.join(root, "index.json"), "null");
        const nullIndex = await new StakeEngineOutcomeSourceReader().analyzeFromDirectory(root);
        expect(nullIndex.analysis).toBeUndefined();
        expect(nullIndex.issues.map((issue) => issue.code)).toContain("stakeengine-standalone-index-malformed");
    });

    it("reports a non-zstd books file without throwing", async () => {
        writeFixture(root);
        fs.writeFileSync(path.join(root, "books_base.jsonl.zst"), "not zstd");

        const result = await new StakeEngineOutcomeSourceReader().analyzeFromDirectory(root);

        expect(result.analysis).toBeUndefined();
        expect(result.issues.map((issue) => issue.code)).toContain("stakeengine-standalone-books-invalid-zstd");
    });
});
