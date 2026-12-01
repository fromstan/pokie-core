export function createRecommendedBlueprint(): Record<string, unknown> {
    return {
        info: {id: "starter-slot", name: "Starter Slot", version: "0.1.0"},
        reels: 5,
        rows: 3,
        symbols: ["A", "K", "Q", "J"],
        availableBets: [1, 2, 5],
        paylines: [
            [0, 0, 0, 0, 0],
            [1, 1, 1, 1, 1],
            [2, 2, 2, 2, 2],
        ],
        paytable: {
            A: {"3": 8, "4": 16, "5": 32},
            K: {"3": 6, "4": 12, "5": 32},
            Q: {"3": 4, "4": 8, "5": 32},
            J: {"3": 1, "4": 2, "5": 6},
        },
        reelStrips: [
            ["A", "K", "Q", "J", "J"],
            ["K", "Q", "A", "J", "J"],
            ["Q", "K", "J", "A", "J"],
            ["K", "J", "Q", "A", "J"],
            ["J", "Q", "K", "J", "A"],
        ],
    };
}
