import {
    ResizableSymbolsCombinationsGenerator,
    VideoSlotConfig,
} from "@fromstan/pokie-core";

describe("ResizableSymbolsCombinationsGenerator heights", () => {
    it("rejects invalid initial heights instead of silently drawing empty reels", () => {
        const config = new VideoSlotConfig();
        config.setReelsNumber(3);

        expect(() => new ResizableSymbolsCombinationsGenerator(config, [3, 3])).toThrow(/positive safe integers/);
        expect(() => new ResizableSymbolsCombinationsGenerator(config, [3, 0, 3])).toThrow(/positive safe integers/);
        expect(() => new ResizableSymbolsCombinationsGenerator(config, [3, 1.5, 3])).toThrow(/positive safe integers/);
    });

    it("rejects invalid later heights and keeps the last valid shape", () => {
        const config = new VideoSlotConfig();
        config.setReelsNumber(3);
        const generator = new ResizableSymbolsCombinationsGenerator(config, [3, 3, 3]);

        expect(() => generator.setReelsHeights([3, 3])).toThrow(/positive safe integers/);
        expect(() => generator.setReelsHeights([3, -1, 3])).toThrow(/positive safe integers/);
        expect(generator.getReelsHeights()).toEqual([3, 3, 3]);

        generator.setReelsHeights([2, 4, 5]);
        expect(generator.getReelsHeights()).toEqual([2, 4, 5]);
    });
});
