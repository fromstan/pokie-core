import fs from "fs";
import path from "path";

const root = path.resolve(__dirname, "../..");

function sourceFiles(directory: string): string[] {
    const absolute = path.join(root, directory);
    if (!fs.existsSync(absolute)) return [];
    const files: string[] = [];
    for (const entry of fs.readdirSync(absolute, {withFileTypes: true})) {
        const child = path.join(absolute, entry.name);
        if (entry.isDirectory()) files.push(...sourceFiles(path.relative(root, child)));
        else if ((/\.(ts|tsx)$/).test(entry.name)) files.push(child);
    }
    return files;
}

function relativeCliImports(file: string): string[] {
    const text = fs.readFileSync(file, "utf8");
    const specifiers: string[] = [];
    const pattern = /(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
        const specifier = match[1];
        if (!specifier.startsWith(".")) continue;
        if ((/(^|\/)(commands|client)(\/|$)/).test(specifier)) specifiers.push(specifier);
    }
    return specifiers;
}

describe("Studio does not import CLI internals", () => {
    it.each(["cli/studio", "cli/studio-client/src"])(
        "%s only imports shared code through public package entry points",
        directory => {
            const offenders = sourceFiles(directory).flatMap(file =>
                relativeCliImports(file).map(specifier => `${path.relative(root, file)} -> ${specifier}`),
            );
            expect(offenders).toEqual([]);
        },
    );
});
