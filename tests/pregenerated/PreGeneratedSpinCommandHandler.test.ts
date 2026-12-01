import {
    buildRoundRecord,
    buildWeightedOutcomeLibrary,
    computeWeightedOutcomeLibraryHash,
    InMemoryIdempotencyRepository,
    InMemoryPreGeneratedOutcomeSource,
    InMemoryPreGeneratedSessionRepository,
    InMemoryWallet,
    LegacyWinComponent,
    PreGeneratedSessionVersionConflictError,
    PreGeneratedSpinCommandHandler,
    WinEvaluationResult,
    type PreGeneratedSpinCommandResult,
    type PreGeneratedSessionState,
    type VersionedPreGeneratedSessionRepository,
} from "@fromstan/pokie-core";

const libraryHash = `sha256:${"a".repeat(64)}`;
const origin = {game: {id: "pregen-game", name: "Pre-generated Game", version: "1.0.0"}, pokieVersion: "2.0.3"};

describe("PreGeneratedSpinCommandHandler compensation", () => {
    it("does not overwrite a newer concurrent session revision while restoring after an idempotency failure", async () => {
        const repo = new InMemoryPreGeneratedSessionRepository();
        const initial: PreGeneratedSessionState = {
            libraryId: "lib",
            libraryHash,
            seed: "seed",
            roundsPlayed: 0,
        };
        await repo.save("session", initial);
        const wallet = new InMemoryWallet();
        await wallet.setBalance("session", 100);
        const concurrent: PreGeneratedSessionState = {...initial, libraryId: "newer-revision", roundsPlayed: 9};
        const source = {
            drawOutcome: () => Promise.resolve({
                libraryId: "lib",
                libraryHash,
                totalWeight: 10,
                outcome: {
                    id: "outcome",
                    weight: 1,
                    record: buildRoundRecord({
                        roundId: "round",
                        origin,
                        betMode: "base",
                        stake: 1,
                        steps: [{screen: [["A"]], winEvaluationResult: new WinEvaluationResult({winComponents: [new LegacyWinComponent(5)]})}],
                    }),
                },
            }),
        };
        const idempotency = {
            load: () => Promise.resolve(undefined),
            save: async () => {
                // Another handler commits a newer revision while this attempt is persisting its result.
                await repo.saveVersioned("session", concurrent, 2);
                throw new Error("idempotency persistence failed");
            },
        };
        const handler = new PreGeneratedSpinCommandHandler(source, wallet, repo, idempotency);

        await expect(handler.handle("session", "request")).rejects.toThrow("idempotency persistence failed");

        expect(await wallet.getBalance("session")).toBe(100);
        expect(await repo.load("session")).toEqual(concurrent);
    });

    it("keeps a winning concurrent result aligned with the compensated wallet", async () => {
        const library = buildWeightedOutcomeLibrary({
            libraryId: "lib",
            outcomes: [{id: "win", weight: 1, record: buildRoundRecord({
                roundId: "round",
                origin,
                betMode: "base",
                stake: 1,
                steps: [{screen: [["A"]], winEvaluationResult: new WinEvaluationResult({winComponents: [new LegacyWinComponent(5)]})}],
            })}],
        });
        const hash = computeWeightedOutcomeLibraryHash(library);
        let state: PreGeneratedSessionState | undefined;
        let version = 0;
        let barrier = 0;
        const waiting: (() => void)[] = [];
        const repository: VersionedPreGeneratedSessionRepository = {
            save: (_sessionId, next) => {
                state = next;
                version++;
                return Promise.resolve();
            },
            load: () => Promise.resolve(state),
            loadVersioned: async () => {
                if (state === undefined) return undefined;
                if (barrier > 0) {
                    const gate = new Promise<void>(resolve => {
                        waiting.push(resolve);
                    });
                    if (waiting.length >= barrier) {
                        barrier = 0;
                        for (const resolve of waiting.splice(0)) resolve();
                    }
                    await gate;
                }
                return {state, version};
            },
            saveVersioned: (sessionId, next, expected) => {
                if (expected !== version) return Promise.reject(new PreGeneratedSessionVersionConflictError(sessionId, expected, version));
                state = next;
                return Promise.resolve(++version);
            },
        };
        const wallet = new InMemoryWallet();
        await wallet.setBalance("session", 100);
        const idempotency = new InMemoryIdempotencyRepository<PreGeneratedSpinCommandResult>();
        const source = new InMemoryPreGeneratedOutcomeSource(library, hash);
        const first = new PreGeneratedSpinCommandHandler(source, wallet, repository, idempotency);
        const second = new PreGeneratedSpinCommandHandler(source, wallet, repository, idempotency);
        await repository.save("session", {libraryId: "lib", libraryHash: hash, seed: "seed", roundsPlayed: 0, credits: 100});

        barrier = 2;
        const results = await Promise.all([first.handle("session", "same"), second.handle("session", "same")]);
        expect(results.map(result => result.status).sort()).toEqual(["conflict", "played"]);
        const played = results.find(result => result.status === "played");
        if (played?.status !== "played") throw new Error("Expected one played result");
        expect(played.result.runtime.balanceAfter).toBe(104);
        await expect(wallet.getBalance("session")).resolves.toBe(104);
        await expect(repository.load("session")).resolves.toMatchObject({roundsPlayed: 1, credits: 104});

        const replay = await (results[0].status === "played" ? first : second).handle("session", "same");
        expect(replay).toEqual(played);
        await expect(wallet.getBalance("session")).resolves.toBe(104);
    });
});
