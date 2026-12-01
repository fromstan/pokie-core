import {PokieClientServer} from "@fromstan/pokie-core";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";

async function get(url: string): Promise<{status: number; contentType: string | null; body: string}> {
    const response = await fetch(url);
    return {status: response.status, contentType: response.headers.get("content-type"), body: await response.text()};
}

describe("PokieClientServer", () => {
    let clientRoot: string;
    let server: PokieClientServer;
    let baseUrl: string;

    beforeEach(async () => {
        clientRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-client-server-test-"));
        fs.writeFileSync(path.join(clientRoot, "index.html"), "<html>preview</html>");
        fs.writeFileSync(path.join(clientRoot, "main.js"), "console.log('hi');");
        fs.writeFileSync(path.join(clientRoot, "style.css"), "body { margin: 0; }");

        server = new PokieClientServer(clientRoot, {host: "127.0.0.1", port: 0});
        const address = await server.start();
        baseUrl = `http://${address.host}:${address.port}`;
    });

    afterEach(async () => {
        await server.stop();
        fs.rmSync(clientRoot, {recursive: true, force: true});
    });

    it("serves index.html for GET /", async () => {
        const {status, contentType, body} = await get(`${baseUrl}/`);

        expect(status).toBe(200);
        expect(contentType).toContain("text/html");
        expect(body).toBe("<html>preview</html>");
    });

    it("serves a .js file with a JavaScript content-type", async () => {
        const {status, contentType, body} = await get(`${baseUrl}/main.js`);

        expect(status).toBe(200);
        expect(contentType).toContain("javascript");
        expect(body).toBe("console.log('hi');");
    });

    it("serves a .css file with a CSS content-type", async () => {
        const {status, contentType} = await get(`${baseUrl}/style.css`);

        expect(status).toBe(200);
        expect(contentType).toContain("text/css");
    });

    it("returns 404 for a file that doesn't exist", async () => {
        const {status} = await get(`${baseUrl}/does-not-exist.js`);

        expect(status).toBe(404);
    });

    it("does not follow a symlink that leaves clientRoot", async () => {
        const outside = path.join(os.tmpdir(), `pokie-client-server-symlink-${process.pid}.txt`);
        fs.writeFileSync(outside, "must not be served");
        fs.symlinkSync(outside, path.join(clientRoot, "leak.txt"));
        try {
            const {status} = await get(`${baseUrl}/leak.txt`);
            expect(status).toBe(404);
        } finally {
            fs.rmSync(outside, {force: true});
        }
    });

    it("returns 500 instead of crashing when an existing asset cannot be read", async () => {
        const spy = jest.spyOn(fs, "readFileSync").mockImplementation(() => {
            const error = new Error("permission denied") as NodeJS.ErrnoException;
            error.code = "EACCES";
            throw error;
        });
        try {
            const {status, body} = await get(`${baseUrl}/index.html`);
            expect(status).toBe(500);
            expect(JSON.parse(body)).toEqual({error: "Could not read static file: index.html."});

            // The server itself is still alive and able to answer a request that does not read a file.
            const config = await get(`${baseUrl}/config`);
            expect(config.status).toBe(200);
        } finally {
            spy.mockRestore();
        }
    });

    it("answers a malformed percent escape with 400 and keeps serving the player UI", async () => {
        const response = await fetch(`${baseUrl}/%E0%A4%A`);

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({error: "Malformed URL encoding in request path."});
        const after = await get(`${baseUrl}/`);
        expect(after.status).toBe(200);
        expect(after.body).toBe("<html>preview</html>");
    });

    it("answers an unparseable request target with 400 and keeps serving the player UI", async () => {
        const response = await new Promise<{status: number; body: string}>((resolve, reject) => {
            const request = http.request(new URL(baseUrl), {path: "http://[", method: "GET"}, res => {
                let body = "";
                res.on("data", chunk => {
                    body += chunk;
                });
                res.on("end", () => resolve({status: res.statusCode ?? 0, body}));
            });
            request.on("error", reject);
            request.end();
        });

        expect(response.status).toBe(400);
        expect(JSON.parse(response.body)).toEqual({error: "Malformed request URL."});
        const after = await get(`${baseUrl}/`);
        expect(after.status).toBe(200);
        expect(after.body).toBe("<html>preview</html>");
    });

    it("returns 404 instead of leaking a file outside clientRoot via path traversal", async () => {
        const outsideFile = path.join(os.tmpdir(), "pokie-client-server-traversal-marker.txt");
        fs.writeFileSync(outsideFile, "should never be served");

        const {status} = await get(`${baseUrl}/../${path.basename(outsideFile)}`);

        expect(status).toBe(404);
        fs.rmSync(outsideFile, {force: true});
    });

    it("returns 405 for a non-GET method", async () => {
        const response = await fetch(`${baseUrl}/`, {method: "POST"});

        expect(response.status).toBe(405);
    });

    it("GET /config reflects the default api address when none is configured", async () => {
        const {status, body} = await get(`${baseUrl}/config`);

        expect(status).toBe(200);
        expect(JSON.parse(body)).toEqual({apiBaseUrl: "http://127.0.0.1:3000"});
    });

    it("treats stop as idempotent and can start again afterwards", async () => {
        await server.stop();
        await expect(server.stop()).resolves.toBeUndefined();

        const restarted = await server.start();
        const response = await fetch(`http://${restarted.host}:${restarted.port}/`);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("<html>preview</html>");
    });

    it("GET /config reflects a configured api address", async () => {
        const configuredServer = new PokieClientServer(clientRoot, {
            host: "127.0.0.1",
            port: 0,
            apiAddress: {host: "127.0.0.1", port: 4123},
        });
        const address = await configuredServer.start();

        const {body} = await get(`http://${address.host}:${address.port}/config`);

        expect(JSON.parse(body)).toEqual({apiBaseUrl: "http://127.0.0.1:4123"});

        await configuredServer.stop();
    });
});
