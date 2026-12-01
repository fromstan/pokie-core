import {
    buildRoundRecord,
    InMemoryPreGeneratedSessionRepository,
    InMemoryWallet,
    LegacyWinComponent,
    PreGeneratedSpinCommandHandler,
    WinEvaluationResult,
    type PreGeneratedSessionState,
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
});
