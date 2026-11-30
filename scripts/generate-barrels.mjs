import fs from "node:fs";
import path from "node:path";

const sourceDirectory = "./src";

const outputFile = "./src/index.ts";

// Browser-only surfaces: exported from ./browser.ts or the explicit ./client/player subpath,
// never from the Node-oriented root barrel.
const excludedFiles = new Set([
    "fixtures/StudioFixtureGame.ts",
    "client/player/index.ts",
    "client/player/renderPlayer.ts",
    "client/player/videoSlotRoundView.ts",
    "studio-client.ts",
    "studio.ts",
]);

function scanDirectory(directory) {
    const files = fs.readdirSync(directory).sort();

    files.forEach((file) => {
        const filePath = path.join(directory, file);
        const stat = fs.statSync(filePath);

        // A directory literally named "internal" holds implementation detail that's never part of
        // the public "@fromstan/pokie-core" API (e.g. the worker_threads transport protocol/entry point behind
        // parallel simulation) — never recursed into, so nothing under it can ever leak into the
        // barrel by accident.
        if (stat.isDirectory() && file === "internal") {
            return;
        }

        if (stat.isDirectory()) {
            scanDirectory(filePath);
        } else if (file !== "index.ts" && path.extname(file) === ".ts") {
            const relativePath = path.relative(sourceDirectory, filePath);
            if (excludedFiles.has(relativePath)) {
                return;
            }
            const fPath = relativePath.replace(".ts", ".js");
            const exportStatement = `export * from "./${fPath}";\n`;
            fs.appendFileSync(outputFile, exportStatement);
        }
    });
}

fs.writeFileSync(outputFile, "");

scanDirectory(sourceDirectory);
