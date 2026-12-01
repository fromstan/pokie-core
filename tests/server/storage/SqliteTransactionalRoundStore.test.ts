import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {
    captureInitialPokieSessionState,
    SessionStateCorruptError,
    SqliteTransactionalRoundStore,
} from "@fromstan/pokie-core";
import {transactionalRoundGame} from "../../contracts/fixtures/TransactionalRoundGame.js";

describe("SqliteTransactionalRoundStore corrupt records", () => {
    it("reports a malformed committed response as corrupt storage, not a raw JSON parse error", async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-sqlite-corrupt-"));
        const file = path.join(directory, "rounds.sqlite");
        const game = transactionalRoundGame();
        try {
            const context = {seed: "sqlite-corrupt"};
            let store = await SqliteTransactionalRoundStore.open(file);
            await store.initialize(
                "session",
                captureInitialPokieSessionState(context, game.createSession(context), game.getSessionSerializer?.(), true, game),
                game,
            );
            await store.close();

            const raw = new DatabaseSync(file);
            raw.prepare("INSERT INTO requests(session_id, request_id, envelope, result) VALUES (?, ?, ?, ?)")
                .run("session", "corrupt", "{}", "{not json");
            raw.close();

            store = await SqliteTransactionalRoundStore.open(file);
            await expect(store.lookupResult("session", "corrupt")).rejects.toBeInstanceOf(SessionStateCorruptError);
            await store.close();
        } finally {
            fs.rmSync(directory, {recursive: true, force: true});
        }
    });

    it("reports a structurally invalid session state as corrupt storage", async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-sqlite-state-"));
        const file = path.join(directory, "rounds.sqlite");
        const game = transactionalRoundGame();
        try {
            const context = {seed: "sqlite-state"};
            let store = await SqliteTransactionalRoundStore.open(file);
            await store.initialize(
                "session",
                captureInitialPokieSessionState(context, game.createSession(context), game.getSessionSerializer?.(), true, game),
                game,
            );
            await store.close();

            const raw = new DatabaseSync(file);
            raw.prepare("UPDATE sessions SET state='null' WHERE id=?").run("session");
            raw.close();

            store = await SqliteTransactionalRoundStore.open(file);
            await expect(store.readSession("session")).rejects.toBeInstanceOf(SessionStateCorruptError);
            await store.close();
        } finally {
            fs.rmSync(directory, {recursive: true, force: true});
        }
    });
});
