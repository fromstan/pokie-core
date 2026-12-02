<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fromstan/pokie/master/docs/assets/brand/pokie-logo-dark.png">
    <img src="https://raw.githubusercontent.com/fromstan/pokie/master/docs/assets/brand/pokie-logo.png" alt="POKIE" width="280">
  </picture>
</p>

<h1 align="center">POKIE Core</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/@fromstan/pokie-core"><img src="https://img.shields.io/npm/v/@fromstan/pokie-core?label=npm" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/@fromstan/pokie-core.svg" alt="license"></a>
  <a href="https://www.npmjs.com/package/@fromstan/pokie-core"><img src="https://img.shields.io/node/v/@fromstan/pokie-core" alt="node"></a>
</p>

POKIE Core is the game-math library behind POKIE: a headless JavaScript/TypeScript runtime for video
slots, plus the authoring and build tooling used by the CLI and Studio.

Part of POKIE: [meta](https://github.com/fromstan/pokie) · **core** ·
[CLI](https://github.com/fromstan/pokie-cli) · [Studio](https://github.com/fromstan/pokie-studio) ·
[examples](https://github.com/fromstan/pokie-examples)

## What it is

POKIE Core gives you game logic, not a casino backend. It runs in Node.js and the browser, works with
lines, ways, clusters, scatter/value pays and mixed evaluators, and supports the mechanics needed to
model a real slot: free games, cascades, resizable grids, respins, Lock & Spin, jackpots, bet modes and
weighted bonuses.

Generated games and production integrations depend on this package only. The meta package, CLI and
Studio are separate packages that build on it.

## What you can do

- **Game design** — one JSON file describes the symbols, reels, paytable, paylines and features.
- **Exact math** — an outcome library can list every possible paid-spin outcome and its weight, so RTP
  and payout distributions are exact, not sampled. For authored additive free games, total RTP is
  derived from the trigger distribution and its retrigger series; features that settle in later rounds
  use simulation.
- **Simulation** — Monte Carlo RTP, hit frequency, volatility and 95% confidence intervals, including
  aggregate runs that keep only statistics instead of every round.
- **Build** — turn a game design into a TypeScript package, an outcome library, a Stake Engine export,
  a PAR workbook or a WASM build.
- **Replay and audit** — round records, seeded replay, provably-fair commits and certification packs.
- **Network primitives** — session serialization plus a local reference HTTP server with pluggable
  session storage and wallet connectors. It is not a casino backend or RGS.

## Install

```bash
npm install @fromstan/pokie-core
```

From a checkout, build the library:

```bash
npm install
npm run build
```

`dist/` is generated and ignored by Git: after pulling or changing the checkout, run `npm run build`
again rather than relying on an older local build.

## Quick start

### Session

```js
import {VideoSlotSession} from "@fromstan/pokie-core";

const session = new VideoSlotSession();
session.play();

session.getSymbolsCombination(); // final screen
session.getWinAmount(); // total round win
session.getWinEvaluationResult(); // unified win breakdown
session.getWinningLines(); // winning-line details
session.getWinningScatters(); // winning-scatter details
```

### Simulation

```js
import {SimulationConfig, Simulation} from "@fromstan/pokie-core";

const simulationConfig = new SimulationConfig();
simulationConfig.setNumberOfRounds(10000);

const simulation = new Simulation(session, simulationConfig);
simulation.run();

simulation.getLastRtp();
simulation.getAverageRtp();
```

Simulation runs fund their session with a simulation bankroll instead of stopping at the demo wallet
balance; the requested round count is a measurement budget, not a risk-of-ruin limit.

Large runs can use `AggregateSimulationRunner`, which keeps only running statistics:

```js
import {AggregateSimulationRunner, VideoSlotSession} from "@fromstan/pokie-core";

const runner = new AggregateSimulationRunner(new VideoSlotSession(), 1_000_000);
const stats = runner.run().getStatistics();

stats.rtp;
stats.rtpConfidenceInterval95; // {low, high}
stats.hitCount;
stats.logicalRoundMetrics?.rounds; // completed paid rounds, when the session reports them
```

### Seeded RNG

```js
import {SymbolsCombinationsGenerator, SeededRandomNumberGenerator, VideoSlotConfig} from "@fromstan/pokie-core";

const config = new VideoSlotConfig();
const generator = new SymbolsCombinationsGenerator(config, new SeededRandomNumberGenerator(12345));

generator.generateSymbolsCombination(); // the same seed reproduces the same combination
```

### CLI and Studio

The separate CLI and Studio packages use this library for authoring. Install the CLI in the project first:

```bash
npm install @fromstan/pokie-cli
npx pokie        # Studio Home
npx pokie .      # open the current project
npx pokie init . # prepare a code-first package
```

See the [CLI reference](https://github.com/fromstan/pokie-cli/blob/master/docs/cli.md) and the
[Studio repository](https://github.com/fromstan/pokie-studio) for the complete workflows.

## The seven objects

| Object | What it is |
|---|---|
| **Game design** | The JSON file where you describe the game. |
| **Project** | A folder POKIE can open. |
| **Game package** | A runnable package built from a game design. |
| **Outcome library** | Every possible outcome of one paid entry spin and how often it occurs. Feature payouts that settle later are derived or simulated separately. |
| **Round record** | What happened in one round, saved for replay or audit. |
| **Simulation report** | RTP, hit frequency, volatility and payout statistics. |
| **Certification pack** | The evidence folder prepared for an auditor. |

The rest — build outputs, indexes, manifests, records and views — is implementation detail. Start
with one design, one package and one simulation report.

## Documentation

- [Getting started](docs/getting-started.md)
- [Glossary and the seven objects](docs/glossary.md)
- [Modeling slot math](docs/math-modeling.md)
- [Simulation](docs/simulation.md)
- [Exact outcome libraries](docs/weighted-outcome-library.md)
- [Game packages](docs/game-packages.md)
- [Reel strip generation](docs/reel-strip-generation.md)
- [Provably fair](docs/provably-fair.md)
- [Certification packs](docs/certification-pack.md)

The full documentation index is [docs/README.md](docs/README.md).

## Examples

See [pokie-examples](https://github.com/fromstan/pokie-examples) for working games covering ways wins,
cluster pays, sticky respins, growing grids, value pays, mixed evaluators and verifiable spins.

## Requirements and scope

POKIE requires Node `>=22.12.0` and ships one ESM build. ES modules and TypeScript `NodeNext`
consumers import it directly; CommonJS `require()` loads the same build through Node's `require(esm)`
support. The runtime also works in the browser, including WASM builds.

POKIE is a game-logic library. It is not an RGS, wallet, compliance platform or certification authority.

> **RNG:** the default `PseudorandomNumberGenerator` uses `Math.random()` and is not cryptographically
> secure. `SecureRandomNumberGenerator` uses Node's `crypto.randomInt`, but it is a building block, not
> an RNG certification. Real-money and regulated games still require independent RNG certification and
> regulatory sign-off, which is outside POKIE's scope. See
> [Reels & Symbol Sequences](docs/reels-and-sequences.md).

## Development

```bash
npm install
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run test:packaging
```

## License

ISC — see [LICENSE](LICENSE).
