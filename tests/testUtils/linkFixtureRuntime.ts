import crypto from "crypto";
import fs from "fs";
import path from "path";

export function linkFixtureRuntime(repositoryRoot: string, fixtureNodeModules: string): void {
    const pokieSymlink = path.join(fixtureNodeModules, "@fromstan", "pokie-core");
    fs.mkdirSync(path.dirname(pokieSymlink), {recursive: true});
    let needsLink = !fs.existsSync(pokieSymlink);
    if (!needsLink) {
        try {
            needsLink = fs.realpathSync(pokieSymlink) !== fs.realpathSync(repositoryRoot);
        } catch {
            needsLink = true;
        }
    }
    if (!needsLink) return;
    const tempLink = path.join(path.dirname(pokieSymlink), `.pokie.tmp-${process.pid}-${crypto.randomUUID()}`);
    fs.rmSync(tempLink, {force: true, recursive: true});
    fs.symlinkSync(repositoryRoot, tempLink, "dir");
    try {
        fs.renameSync(tempLink, pokieSymlink);
    } catch (error) {
        fs.rmSync(tempLink, {force: true, recursive: true});
        throw error;
    }
}
