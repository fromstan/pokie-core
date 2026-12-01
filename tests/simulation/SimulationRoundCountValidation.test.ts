import {
    AggregateSimulationRunner,
    Simulation,
    SimulationConfig,
    VideoSlotSession,
} from "@fromstan/pokie-core";

describe("simulation round-count validation", () => {
    it("rejects fractional, negative and NaN Simulation budgets", () => {
        const make = (rounds: number) => {
            const config = new SimulationConfig();
            config.setNumberOfRounds(rounds);
            return new Simulation(new VideoSlotSession(), config);
        };

        expect(() => make(1.5)).toThrow(/numberOfRounds.*non-negative safe integer/i);
        expect(() => make(-1)).toThrow(/numberOfRounds.*non-negative safe integer/i);
        expect(() => make(Number.NaN)).toThrow(/numberOfRounds.*non-negative safe integer/i);
    });

    it("still accepts zero and Infinity, including the documented play-until strategy budget", () => {
        for (const rounds of [0, Number.POSITIVE_INFINITY]) {
            const config = new SimulationConfig();
            config.setNumberOfRounds(rounds);
            expect(new Simulation(new VideoSlotSession(), config).getTotalNumberOfRounds()).toBe(rounds);
        }
    });

    it("rejects fractional and negative AggregateSimulationRunner budgets", () => {
        expect(() => new AggregateSimulationRunner(new VideoSlotSession(), 1.5)).toThrow(/rounds.*non-negative safe integer/i);
        expect(() => new AggregateSimulationRunner(new VideoSlotSession(), -1)).toThrow(/rounds.*non-negative safe integer/i);
        expect(() => new AggregateSimulationRunner(new VideoSlotSession(), Number.NaN)).toThrow(/rounds.*non-negative safe integer/i);
    });
});
