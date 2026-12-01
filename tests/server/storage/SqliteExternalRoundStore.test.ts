import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {commandEnvelope, SessionStateCorruptError, SqliteExternalRoundStore} from "@fromstan/pokie-core";
import {ControllableDurableWallet} from "../wallet/fixtures/ControllableDurableWallet.js";
import {transactionalRoundGame} from "../../contracts/fixtures/TransactionalRoundGame.js";

describe("SqliteExternalRoundStore corrupt records", () => {
    it("reports corrupt session, intent and result rows as storage corruption", async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-external-corrupt-"));
        const database = path.join(directory, "rounds.sqlite");
        const wallet = await ControllableDurableWallet.open(path.join(directory, "wallet.sqlite"));
        try {
            let store = await SqliteExternalRoundStore.open(database, wallet);
            await store.close();

            const raw = new DatabaseSync(database);
            raw.prepare("INSERT INTO external_sessions(id, state, version, pending) VALUES (?, ?, ?, ?)")
                .run("session", "{bad", 1, null);
            raw.prepare("INSERT INTO external_requests(session_id, request_id, envelope, intent, result, owner, expires) VALUES (?, ?, ?, ?, ?, ?, ?)")
                .run("session", "intent", "{}", "{bad", null, null, 0);
            raw.prepare("INSERT INTO external_requests(session_id, request_id, envelope, intent, result, owner, expires) VALUES (?, ?, ?, ?, ?, ?, ?)")
                .run("session", "result", "{}", "{}", "{bad", null, 0);
            raw.close();

            store = await SqliteExternalRoundStore.open(database, wallet);
            await expect(store.readSession("session")).rejects.toBeInstanceOf(SessionStateCorruptError);
            await expect(store.lookupResult("session", "result")).rejects.toBeInstanceOf(SessionStateCorruptError);
            await expect(store.pendingCommands()).rejects.toBeInstanceOf(SessionStateCorruptError);
            await store.close();
        } finally {
            wallet.close();
            fs.rmSync(directory, {recursive: true, force: true});
        }
    });

    it("reports valid JSON rows with the wrong shape as storage corruption", async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-external-state-"));
        const database = path.join(directory, "rounds.sqlite");
        const wallet = await ControllableDurableWallet.open(path.join(directory, "wallet.sqlite"));
        try {
            let store = await SqliteExternalRoundStore.open(database, wallet);
            await store.close();

            const raw = new DatabaseSync(database);
            raw.prepare("INSERT INTO external_sessions(id, state, version, pending) VALUES (?, ?, ?, ?)")
                .run("session", "null", 1, null);
            raw.prepare("INSERT INTO external_requests(session_id, request_id, envelope, intent, result, owner, expires) VALUES (?, ?, ?, ?, ?, ?, ?)")
                .run("session", "round", "{}", "{}", JSON.stringify({state: {logicalRound: {id: "round"}}}), null, 0);
            raw.prepare("INSERT INTO external_requests(session_id, request_id, envelope, intent, result, owner, expires) VALUES (?, ?, ?, ?, ?, ?, ?)")
                .run("session", "pending", "{}", "{}", null, null, 0);
            raw.close();

            store = await SqliteExternalRoundStore.open(database, wallet);
            await expect(store.readSession("session")).rejects.toBeInstanceOf(SessionStateCorruptError);
            await expect(store.lookupRound("session", "round")).rejects.toBeInstanceOf(SessionStateCorruptError);
            await expect(store.pendingCommands()).rejects.toBeInstanceOf(SessionStateCorruptError);
            await store.close();
        } finally {
            wallet.close();
            fs.rmSync(directory, {recursive: true, force: true});
        }
    });

    it.each(["{not json", "{}"])("recovers a retained intent %s as corrupt-state, not a storage error", async intent => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pokie-external-recover-"));
        const database = path.join(directory, "rounds.sqlite");
        const wallet = await ControllableDurableWallet.open(path.join(directory, "wallet.sqlite"));
        try {
            let store = await SqliteExternalRoundStore.open(database, wallet);
            await store.close();

            const command = {kind: "spin" as const, sessionId: "session", requestId: "round"};
            const raw = new DatabaseSync(database);
            raw.prepare("INSERT INTO external_requests(session_id, request_id, envelope, intent, result, owner, expires) VALUES (?, ?, ?, ?, ?, ?, ?)")
                .run("session", "round", commandEnvelope(command), intent, null, null, 0);
            raw.close();

            store = await SqliteExternalRoundStore.open(database, wallet);
            await expect(store.recover(command, transactionalRoundGame(), () =>
                Promise.reject(new Error("Corrupt intent must be rejected before preparation.")))).resolves.toMatchObject({
                status: "corrupt-state",
                sessionId: "session",
            });
            await store.close();
        } finally {
            wallet.close();
            fs.rmSync(directory, {recursive: true, force: true});
        }
    });
});
