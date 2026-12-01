import {
    Paytable,
    SymbolsCombination,
    SymbolsSequence,
    VideoSlotConfig,
    VideoSlotSession,
    VideoSlotSessionSerializer,
} from "@fromstan/pokie-core";

// The public generic is T extends string | number | symbol. These tests use real Symbol values so a
// JSON clone (which silently turns them into null) or an Object.keys/Object.values pass (which skips
// symbol-keyed records) cannot quietly reduce a type-valid game to an empty screen or lost wins.
describe("Symbol-valued symbol ids", () => {
    const A = Symbol("A");
    const B = Symbol("B");
    const S = Symbol("S");

    it("round-trips a SymbolsCombination without replacing symbol ids with null", () => {
        const combination = new SymbolsCombination<symbol>().fromMatrix([[A, B], [B, A]]);
        expect(combination.toMatrix()).toEqual([[A, B], [B, A]]);

        const copy = combination.toMatrix();
        copy[0][0] = B;
        expect(combination.getSymbols(0)).toEqual([A, B]);
    });

    it("keeps symbol keys in the paytable map and available-symbol listing", () => {
        const paytable = Paytable.explicit([1], [A, B], []);
        paytable.setPayoutForSymbol(A, 3, 5);

        expect(paytable.getAvailableSymbolsForBet(1)).toEqual([A, B]);
        expect(paytable.getWinAmountForSymbol(A, 3, 1)).toBe(5);

        const map = paytable.toMap();
        expect(map[1][A][3]).toBe(5);
        const roundTripped = Paytable.explicit([1], [A, B], []).fromMap(map);
        expect(roundTripped.getWinAmountForSymbol(A, 3, 1)).toBe(5);
    });

    it("keeps a symbol literally named __proto__ as an own paytable row", () => {
        const paytable = new Paytable([1], ["__proto__"], [], 3);
        expect(paytable.getWinAmountForSymbol("__proto__", 3, 1)).toBe(1);
        expect(paytable.getAvailableSymbolsForBet(1)).toContain("__proto__");

        const map = paytable.toMap();
        expect(Object.hasOwn(map[1], "__proto__")).toBe(true);
        expect((Reflect.get(map[1], "__proto__") as Record<number, number>)[3]).toBe(1);

        paytable.setPayoutForSymbol("__proto__", 3, 5);
        expect(paytable.getWinAmountForSymbol("__proto__", 3, 1)).toBe(5);
        expect(({} as Record<number, unknown>)[3]).toBeUndefined();
    });

    it("builds a sequence from symbol-keyed count and weight records", () => {
        const counts: Record<symbol, number> = {[A]: 2, [B]: 1};
        expect(new SymbolsSequence<symbol>().fromNumbersOfSymbols(counts).toArray()).toEqual([A, A, B]);

        const weights: Record<symbol, number> = {[A]: 50, [B]: 50};
        expect(new SymbolsSequence<symbol>().fromSymbolsWeights(weights, 4).toArray()).toEqual([A, A, B, B]);
    });

    it("plays and pays a line win when every symbol id is a Symbol", () => {
        const config = new VideoSlotConfig<symbol>();
        config.setReelsNumber(3);
        config.setReelsSymbolsNumber(1);
        config.setAvailableSymbols([A, B]);
        config.setWildSymbols([]);
        config.setScatterSymbols([]);
        config.setSymbolsSequences(
            Array.from({length: 3}, () => new SymbolsSequence<symbol>().fromArray([A])),
        );
        const paytable = Paytable.explicit(config.getAvailableBets(), [A, B], []);
        paytable.setPayoutForSymbol(A, 3, 5);
        config.setPaytable(paytable);

        const session = new VideoSlotSession(config);
        session.setBet(1);
        session.play();

        expect(session.getSymbolsCombination().toMatrix()).toEqual([[A], [A], [A]]);
        expect(session.getWinAmount()).toBe(5);
        expect(session.getCreditsAmount()).toBe(1004);
    });

    it("pays a scatter whose string id is __proto__", () => {
        const X = "__proto__";
        const config = new VideoSlotConfig();
        config.setReelsNumber(3);
        config.setReelsSymbolsNumber(1);
        config.setAvailableSymbols([X, "A"]);
        config.setWildSymbols([]);
        config.setScatterSymbols([X]);
        config.setSymbolsSequences(
            Array.from({length: 3}, () => new SymbolsSequence().fromArray([X])),
        );
        const paytable = Paytable.explicit(config.getAvailableBets(), [X, "A"], []);
        paytable.setPayoutForSymbol(X, 3, 10);
        config.setPaytable(paytable);

        const session = new VideoSlotSession(config);
        session.setBet(1);
        session.play();

        const scatters = session.getWinningScatters();
        expect(Object.hasOwn(scatters, X)).toBe(true);
        expect((Reflect.get(scatters, X) as {getWinAmount(): number}).getWinAmount()).toBe(10);
        expect(session.getWinAmount()).toBe(10);

        const payload = new VideoSlotSessionSerializer().getRoundData(session);
        expect(Object.hasOwn(payload.winningScatters ?? {}, X)).toBe(true);
        expect((Reflect.get(payload.winningScatters ?? {}, X) as {winAmount: number}).winAmount).toBe(10);
    });

    it("pays symbol-keyed scatter wins", () => {
        const config = new VideoSlotConfig<symbol>();
        config.setReelsNumber(3);
        config.setReelsSymbolsNumber(1);
        config.setAvailableSymbols([A, S]);
        config.setWildSymbols([]);
        config.setScatterSymbols([S]);
        config.setSymbolsSequences(
            Array.from({length: 3}, () => new SymbolsSequence<symbol>().fromArray([S])),
        );
        const paytable = Paytable.explicit(config.getAvailableBets(), [A, S], []);
        paytable.setPayoutForSymbol(S, 3, 10);
        config.setPaytable(paytable);

        const session = new VideoSlotSession(config);
        session.setBet(1);
        session.play();

        const scatters = session.getWinningScatters();
        expect(Object.getOwnPropertySymbols(scatters)).toContain(S);
        expect(scatters[S].getWinAmount()).toBe(10);
        expect(session.getWinAmount()).toBe(10);
    });
});
