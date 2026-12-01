import {
    SeededRandomNumberGenerator,
    SymbolsSequence,
    VariableHeightSymbolsCombinationsGenerator,
    VideoSlotConfig,
    VideoSlotSession,
} from "@fromstan/pokie-core";

describe("VariableHeightSymbolsCombinationsGenerator", () => {
    it("returns numeric heights for the documented fromNumbersOfSymbols recipe", () => {
        const config = new VideoSlotConfig();
        config.setReelsNumber(3);
        const heightWeights = Array.from(
            {length: 3},
            () => new SymbolsSequence<number>().fromNumbersOfSymbols({3: 70, 4: 20, 5: 10}),
        );
        const generator = new VariableHeightSymbolsCombinationsGenerator(
            config,
            heightWeights,
            new SeededRandomNumberGenerator(42),
        );
        const session = new VideoSlotSession(config, generator);

        session.play();

        const heights = generator.getLastReelsHeights();
        expect(heights.every((height) => Number.isSafeInteger(height))).toBe(true);
        expect(heights[0] + 1).toBeGreaterThan(1);
        expect(session.getSymbolsCombination().toMatrix().map((reel) => reel.length)).toEqual(heights);
    });

    it("rejects a height pool that can draw a non-positive or fractional height", () => {
        const config = new VideoSlotConfig();
        config.setReelsNumber(3);
        const heightWeights = [
            new SymbolsSequence<number>().fromArray([0]),
            new SymbolsSequence<number>().fromArray([3]),
            new SymbolsSequence<number>().fromArray([4]),
        ];
        const generator = new VariableHeightSymbolsCombinationsGenerator(
            config,
            heightWeights,
            new SeededRandomNumberGenerator(1),
        );

        expect(() => new VideoSlotSession(config, generator)).toThrow(/invalid height/);
    });
});
