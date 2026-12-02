import {validateExecutableState} from "../../../runtime/validateExecutableState.js";
import type {PokieSessionState} from "../PokieSessionState.js";

/** Storage-boundary validation for a state whose owning game is not loaded. */
export function assertValidSessionState(value: unknown): asserts value is PokieSessionState {
    if (!isRecord(value)) {
        throw new Error("Session state must be a JSON object.");
    }
    for (const key of ["bet", "win"] as const) {
        if (typeof value[key] !== "number" || !Number.isFinite(value[key])) {
            throw new Error(`Session state.${key} must be finite.`);
        }
    }
    if (value.screen !== undefined && (!Array.isArray(value.screen) || !value.screen.every(Array.isArray))) {
        throw new Error("Session state.screen must be an array of reels when present.");
    }
    // Storage has no selected game. Only its runtime can authorize and validate a custom codec.
    if (value.executionState === "durably-restorable" && (value.stateSchema as PokieSessionState["stateSchema"])?.kind !== "custom") validateExecutableState(value.featureState);
    if (value.credits !== undefined && (typeof value.credits !== "number" || !Number.isFinite(value.credits) || value.credits < 0)) throw new Error("Session credits must be finite and non-negative.");
    if (value.executionState !== undefined && value.executionState !== "durably-restorable" && value.executionState !== "live-only") throw new Error("Invalid restoration capability.");
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasOwn(value: Record<string, unknown>, key: string): boolean {
    return Reflect.apply(Object.prototype.hasOwnProperty, value, [key]);
}
