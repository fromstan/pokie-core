import type {GameSessionHandling} from "./GameSessionHandling.js";
import type {LastStakeAmountDetermining} from "./LastStakeAmountDetermining.js";
import type {StakeAmountDetermining} from "./StakeAmountDetermining.js";

// Feature-detected: a session implementing StakeAmountDetermining (e.g.
// VideoSlotWithFreeGamesSession) is asked what its next play() will actually charge — 0 during an
// in-progress free-games round, for instance. A session that doesn't implement it is assumed to
// always charge its full nominal bet; the wallet balance is never used to infer "this must be
// free" on its own (a session's canPlayNextGame() can legitimately allow a spin at any balance for
// reasons unrelated to a free round, so balance alone isn't a safe signal).
export function determineStakeAmount(session: GameSessionHandling, nominalBet: number): number {
    if (!supportsStakeAmountDetermining(session)) {
        return nominalBet;
    }
    return session.getStakeAmount();
}

// What the round that has just finished was actually charged. This is the right value for a round
// record: a paid spin that triggers free games charges its bet, even though getStakeAmount() already
// reports 0 for the free spins that follow. Sessions that cannot report their last charge fall back
// to the next-play stake, which is correct for every session without a feature.
export function determineLastPlayedStakeAmount(session: GameSessionHandling, nominalBet: number): number {
    if (supportsLastStakeAmountDetermining(session)) {
        return session.getLastStakeAmount();
    }
    return determineStakeAmount(session, nominalBet);
}

function supportsStakeAmountDetermining(
    session: GameSessionHandling,
): session is GameSessionHandling & StakeAmountDetermining {
    return typeof (session as Partial<StakeAmountDetermining>).getStakeAmount === "function";
}

function supportsLastStakeAmountDetermining(
    session: GameSessionHandling,
): session is GameSessionHandling & LastStakeAmountDetermining {
    return typeof (session as Partial<LastStakeAmountDetermining>).getLastStakeAmount === "function";
}
