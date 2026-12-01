import {computeGameBlueprintHash, createStarterGameBlueprint} from "@fromstan/pokie-core";

describe("computeGameBlueprintHash", () => {
    it("treats an explicitly undefined optional field as absent", () => {
        const blueprint = createStarterGameBlueprint();

        expect(computeGameBlueprintHash({...blueprint, reelSequences: undefined}))
            .toBe(computeGameBlueprintHash(blueprint));
    });
});
