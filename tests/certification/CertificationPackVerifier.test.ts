import fs from "fs";
import os from "os";
import path from "path";
import {CertificationPackBuilder, CertificationPackVerifier, DEFAULT_CERTIFICATION_PACK_TEMPLATE} from "@fromstan/pokie-core";
import {ensureAtomicDirectoryExchange} from "../testUtils/atomicDirectoryExchange.js";
import {buildSourceOutcomeLibraryFolder, CERTIFICATION_TEST_POKIE_VERSION} from "./CertificationPackTestFixtures.js";

ensureAtomicDirectoryExchange();

describe("CertificationPackVerifier template authority", () => {
    let tmpRoot: string;
    let libraryDir: string;
    let certDir: string;

    beforeEach(async () => {
        tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cert-verifier-template-"));
        libraryDir = path.join(tmpRoot, "library");
        certDir = path.join(tmpRoot, "certification");
        await buildSourceOutcomeLibraryFolder(libraryDir, ["base"]);
        const built = await new CertificationPackBuilder(CERTIFICATION_TEST_POKIE_VERSION).buildFromBundle(
            libraryDir,
            [{modeName: "base", seed: "template-authority", sampleCount: 1}],
            certDir,
        );
        expect(built.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    });

    afterEach(() => {
        fs.rmSync(tmpRoot, {recursive: true, force: true});
    });

    it("verifies the default-template pack when no template is supplied", async () => {
        const issues = await new CertificationPackVerifier().verify(certDir, {sourceLibraryDir: libraryDir});
        expect(issues.filter((issue) => issue.severity === "error")).toEqual([]);
    });

    it("does not silently ignore a malformed explicitly supplied template", async () => {
        const templateFile = path.join(tmpRoot, "bad-template.json");
        fs.writeFileSync(templateFile, "{ not json");
        const issues = await new CertificationPackVerifier().verify(certDir, {sourceLibraryDir: libraryDir, templateFile});
        expect(issues).toEqual(expect.arrayContaining([
            expect.objectContaining({severity: "error", code: "certification-pack-authority-mismatch", message: expect.stringMatching(/json/i)}),
        ]));
    });

    it("rejects a different valid template for a pack rendered with the default template", async () => {
        const templateFile = path.join(tmpRoot, "different-template.json");
        fs.writeFileSync(templateFile, JSON.stringify({...DEFAULT_CERTIFICATION_PACK_TEMPLATE, title: "A different evidence title"}));
        const issues = await new CertificationPackVerifier().verify(certDir, {sourceLibraryDir: libraryDir, templateFile});
        expect(issues).toEqual(expect.arrayContaining([
            expect.objectContaining({severity: "error", code: "certification-pack-authority-mismatch", message: expect.stringContaining("differs from the default template")}),
        ]));
    });

    it("reports a missing index.json as a structural error instead of throwing", async () => {
        fs.rmSync(path.join(certDir, "index.json"));
        const issues = await new CertificationPackVerifier().verify(certDir, {sourceLibraryDir: libraryDir});
        expect(issues).toEqual(expect.arrayContaining([
            expect.objectContaining({severity: "error", code: "certification-pack-bundle-manifest-missing"}),
        ]));
    });

    it("reports a missing samples attachment", async () => {
        fs.rmSync(path.join(certDir, "samples_base.jsonl"));
        const issues = await new CertificationPackVerifier().verify(certDir, {sourceLibraryDir: libraryDir});
        expect(issues).toEqual(expect.arrayContaining([
            expect.objectContaining({severity: "error", code: "certification-pack-bundle-samples-file-missing"}),
        ]));
    });

    it("refuses a samplesFile path escaping the pack", async () => {
        const indexFile = path.join(certDir, "index.json");
        const index = JSON.parse(fs.readFileSync(indexFile, "utf-8")) as {modes: {samplesFile: string}[]};
        index.modes[0].samplesFile = "../outside.jsonl";
        fs.writeFileSync(indexFile, JSON.stringify(index, null, 2));
        fs.writeFileSync(path.join(tmpRoot, "outside.jsonl"), fs.readFileSync(path.join(certDir, "samples_base.jsonl")));
        const issues = await new CertificationPackVerifier().verify(certDir, {sourceLibraryDir: libraryDir});
        expect(issues).toEqual(expect.arrayContaining([
            expect.objectContaining({severity: "error", code: "certification-pack-verify-path-unsafe"}),
        ]));
    });

    it("detects a tampered rendered pack file", async () => {
        fs.appendFileSync(path.join(certDir, "pack.pdf"), "\n");
        const issues = await new CertificationPackVerifier().verify(certDir, {sourceLibraryDir: libraryDir});
        expect(issues).toEqual(expect.arrayContaining([
            expect.objectContaining({severity: "error", code: "certification-pack-invalid"}),
        ]));
    });
});
