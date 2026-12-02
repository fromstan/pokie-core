import fs from "fs";
import os from "os";
import path from "path";
import {OutcomeLibraryFolderValidator, OutcomeLibraryFolderWriter} from "@fromstan/pokie-core";
import {buildOutcomeLibraryFolderModeInput} from "./OutcomeLibraryFolderTestFixtures.js";

describe("OutcomeLibraryFolderValidator analysis shape", () => {
    let root: string;
    let bundle: string;

    beforeEach(async () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-outcomelibrary-validator-"));
        bundle = path.join(root, "bundle");
        await new OutcomeLibraryFolderWriter("1.3.0").writeToDirectory(
            [buildOutcomeLibraryFolderModeInput("base", "analysis-lib")],
            bundle,
        );
    });

    afterEach(() => {
        fs.rmSync(root, {recursive: true, force: true});
    });

    it("accepts the canonical analysis object", async () => {
        const issues = await new OutcomeLibraryFolderValidator().validate(bundle);
        expect(issues.filter(issue => issue.severity === "error")).toEqual([]);
    });

    it("deep validation cross-checks generator identity against the outcomes", async () => {
        const indexPath = path.join(bundle, "index.json");
        const index = JSON.parse(fs.readFileSync(indexPath, "utf-8")) as {
            modes: {analysis: unknown; generator?: Record<string, unknown>}[];
        };
        index.modes[0].generator = {
            algorithm: "forged",
            strategy: "exact",
            totalOutcomeSpaceSize: 1,
            sampledRawCount: 1,
            pokieVersion: "1.0.0",
            game: {id: "forged-game", name: "Forged", version: "9.9.9"},
            configHash: `sha256:${"0".repeat(64)}`,
            maxExactOutcomeSpaceSize: 1,
            generatedAt: new Date(0).toISOString(),
        };
        fs.writeFileSync(indexPath, JSON.stringify(index));

        const issues = await new OutcomeLibraryFolderValidator().validate(bundle, {deep: true});

        expect(issues).toEqual(expect.arrayContaining([
            expect.objectContaining({code: "outcome-library-folder-generator-mismatch", severity: "error"}),
        ]));
    });

    it.each([
        ["array", []],
        ["empty object", {}],
        ["missing metrics", {totalWeight: 1, rtp: 1, hitFrequency: 0.5}],
        ["non-finite metric", {totalWeight: 1, rtp: null, hitFrequency: 0.5, zeroWinFrequency: 0.5,
            variance: 0, standardDeviation: 0, maxWin: 1, maxWinProbability: 0.5, payoutDistribution: []}],
    ])("rejects a malformed stored analysis (%s)", async (_label, analysis) => {
        const indexPath = path.join(bundle, "index.json");
        const index = JSON.parse(fs.readFileSync(indexPath, "utf-8")) as {modes: {analysis: unknown}[]};
        index.modes[0].analysis = analysis;
        fs.writeFileSync(indexPath, JSON.stringify(index));

        const issues = await new OutcomeLibraryFolderValidator().validate(bundle);

        expect(issues).toEqual(expect.arrayContaining([
            expect.objectContaining({
                code: "outcome-library-folder-manifest-mode-field-invalid",
                severity: "error",
                details: {modeName: "base", field: "analysis"},
            }),
        ]));
    });
});
