import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {GamePackageInspector} from "@fromstan/pokie-core";

describe("GamePackageInspector", () => {
    let root: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-package-inspector-"));
    });

    afterEach(() => {
        fs.rmSync(root, {recursive: true, force: true});
    });

    it.each([["null", "null"], ["array", "[]"], ["string", "\"x\""], ["number", "1"]])(
        "rejects a package.json containing %s instead of throwing or reporting it as a package",
        (_label, content) => {
            const directory = path.join(root, _label);
            fs.mkdirSync(directory);
            fs.writeFileSync(path.join(directory, "package.json"), content);
            const report = new GamePackageInspector().inspect(directory);
            expect(report.valid).toBe(false);
            expect(report.error).toMatch(/must contain a JSON object/);
        },
    );

    it("keeps only string metadata from a well-formed package.json", () => {
        const directory = path.join(root, "valid");
        fs.mkdirSync(directory);
        fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({name: "sample", version: 1, description: "ok"}));
        expect(new GamePackageInspector().inspect(directory)).toMatchObject({
            valid: true,
            packageJson: {name: "sample", description: "ok"},
        });
    });
});
