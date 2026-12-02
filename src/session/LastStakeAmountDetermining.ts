// Optional, feature-detected capability (same pattern as StakeAmountDetermining): a session MAY
// implement this to report the actual stake the round it just played was charged, as opposed to the
// stake its *next* play() would charge (see StakeAmountDetermining). The two differ exactly when a
// round enters a feature: a paid spin that triggers free games charges its normal bet, but the
// session's own getStakeAmount() then reports 0 for the free spins that follow.
//
// Round-record builders use this when available, so a paid trigger round is not recorded as a
// zero-stake round. Sessions without a feature (or without this interface) fall back to the normal
// next-play stake, which is also the stake they always charge.
export interface LastStakeAmountDetermining {
    getLastStakeAmount(): number;
}
