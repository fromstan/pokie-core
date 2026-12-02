import fs from "fs";
import http from "http";
import net from "net";
import os from "os";
import path from "path";
import {
    buildRoundRecord,
    LegacyWinComponent,
    OutcomeLibraryFolderWriter,
    OutcomeSourceDevServer,
    ProjectTargetResolver,
    WinEvaluationResult,
} from "@fromstan/pokie-core";

async function postJson(url: string, body?: unknown): Promise<{status: number; body: Record<string, unknown>}> {
    const response = await fetch(url, {
        method: "POST",
        headers: body === undefined ? undefined : {"Content-Type": "application/json"},
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {status: response.status, body: (await response.json()) as Record<string, unknown>};
}

function requestRawTarget(baseUrl: string, target: string): Promise<{status: number; body: string}> {
    return new Promise((resolve, reject) => {
        const request = http.request(new URL(baseUrl), {path: target, method: "GET"}, response => {
            let body = "";
            response.on("data", chunk => {
                body += chunk;
            });
            response.on("end", () => resolve({status: response.statusCode ?? 0, body}));
        });
        request.on("error", reject);
        request.end();
    });
}

describe("OutcomeSourceDevServer", () => {
    let root: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-outcome-source-server-"));
    });

    afterEach(() => {
        fs.rmSync(root, {recursive: true, force: true});
    });

    it("rejects an empty requestId with 400 before the pre-generated build layer sees it", async () => {
        const origin = {game: {id: "source-game", name: "Source Game", version: "1.0.0"}, pokieVersion: "2.0.3"};
        const record = (roundId: string, win: number) => buildRoundRecord({
            roundId,
            origin,
            betMode: "base",
            stake: 1,
            steps: [{screen: [["A"]], winEvaluationResult: new WinEvaluationResult({winComponents: [new LegacyWinComponent(win)]})}],
        });
        const libraryDir = path.join(root, "library");
        await new OutcomeLibraryFolderWriter("2.0.3").writeToDirectory([{
            modeName: "base",
            libraryId: "source-lib",
            outcomes: [
                {id: "0", weight: 1, record: record("round-0", 0)},
                {id: "1", weight: 1, record: record("round-1", 5)},
            ],
        }], libraryDir);

        const project = await new ProjectTargetResolver().resolve(libraryDir);
        if (project === undefined) throw new Error("Could not resolve the outcome-library fixture.");
        const server = new OutcomeSourceDevServer(project, "base", {host: "127.0.0.1", port: 0});
        const address = await server.start();
        const base = `http://${address.host}:${address.port}`;
        try {
            const created = await postJson(`${base}/sessions`, {seed: "source-seed", initialBalance: 100});
            expect(created.status).toBe(201);
            const sessionId = created.body.sessionId as string;

            const malformed = await postJson(`${base}/sessions/%E0%A4%A/spin`, {requestId: "x"});
            expect(malformed.status).toBe(400);
            expect(malformed.body.error).toMatch(/Malformed URL encoding/);

            const empty = await postJson(`${base}/sessions/${sessionId}/spin`, {requestId: ""});
            expect(empty.status).toBe(400);
            expect(String(empty.body.error)).toMatch(/requestId.*non-empty/i);

            const played = await postJson(`${base}/sessions/${sessionId}/spin`, {requestId: "valid"});
            expect(played.status).toBe(200);
            expect(played.body.sessionId).toBe(sessionId);

            for (const body of [null, [], 123, "x", true]) {
                const create = await postJson(`${base}/sessions`, body);
                expect(create.status).toBe(400);
                expect(create.body.error).toMatch(/JSON object/);
                const spin = await postJson(`${base}/sessions/${sessionId}/spin`, body);
                expect(spin.status).toBe(400);
                expect(spin.body.error).toMatch(/JSON object/);
            }
            const nonFiniteSeed = await fetch(`${base}/sessions`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: '{"seed":1e309}',
            });
            expect(nonFiniteSeed.status).toBe(400);
            expect(await nonFiniteSeed.json()).toEqual({error: '"seed" must be a finite number.'});

            const versioned = await postJson(`${base}/sessions/${sessionId}/spin`, {expectedSessionVersion: 1});
            expect(versioned.status).toBe(400);
            expect(versioned.body.error).toMatch(/expectedSessionVersion.*not supported/);

            const unchanged = await fetch(`${base}/sessions/${sessionId}`);
            expect(unchanged.status).toBe(200);
            expect((await unchanged.json() as {credits: number}).credits).toBe(played.body.credits);

            const malformedTarget = await requestRawTarget(base, "http://[");
            expect(malformedTarget.status).toBe(400);
            expect(JSON.parse(malformedTarget.body)).toEqual({error: "Malformed request URL."});
            expect((await fetch(`${base}/health`)).status).toBe(200);
        } finally {
            await server.stop();
        }
    });

    it("bounds stalled-body shutdown and rejects oversized request bodies", async () => {
        const origin = {game: {id: "source-game", name: "Source Game", version: "1.0.0"}, pokieVersion: "2.0.3"};
        const record = (roundId: string, win: number) => buildRoundRecord({
            roundId,
            origin,
            betMode: "base",
            stake: 1,
            steps: [{screen: [["A"]], winEvaluationResult: new WinEvaluationResult({winComponents: [new LegacyWinComponent(win)]})}],
        });
        const libraryDir = path.join(root, "bounded-library");
        await new OutcomeLibraryFolderWriter("2.0.3").writeToDirectory([{
            modeName: "base",
            libraryId: "bounded-lib",
            outcomes: [{id: "0", weight: 1, record: record("round-0", 0)}],
        }], libraryDir);
        const project = await new ProjectTargetResolver().resolve(libraryDir);
        if (project === undefined) throw new Error("Could not resolve the outcome-library fixture.");
        const server = new OutcomeSourceDevServer(project, "base", {host: "127.0.0.1", port: 0, shutdownTimeoutMs: 50});
        const address = await server.start();
        const base = `http://${address.host}:${address.port}`;
        let socket: net.Socket | undefined;
        try {
            const oversized = await fetch(`${base}/sessions`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: `{${"x".repeat(1024 * 1024)}}`,
            });
            expect(oversized.status).toBe(413);
            expect(await oversized.json()).toMatchObject({code: "payload-too-large"});
            expect((await fetch(`${base}/health`)).status).toBe(200);

            socket = net.connect(address.port, address.host);
            socket.on("error", () => undefined);
            await new Promise<void>(resolve => {
                socket!.once("connect", () => resolve());
            });
            socket.write("POST /sessions HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{");
            await new Promise(resolve => {
                setTimeout(resolve, 50);
            });
            const started = Date.now();
            await server.stop();
            expect(Date.now() - started).toBeLessThan(2_000);
        } finally {
            socket?.destroy();
            await server.stop();
        }
    });
});
