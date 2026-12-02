import http, {IncomingMessage, ServerResponse} from "http";
import crypto from "crypto";
import {SecureWeightedOutcomeRandomSource} from "../pregenerated/SecureWeightedOutcomeRandomSource.js";
import {SeededWeightedOutcomeRandomSource} from "../pregenerated/SeededWeightedOutcomeRandomSource.js";
import {deriveDeterministicSeed} from "../pregenerated/deriveDeterministicSeed.js";
import type {PreGeneratedRoundReplayDescriptor} from "../pregenerated/PreGeneratedRoundReplayDescriptor.js";
import type {WeightedOutcomeRandomSource} from "../pregenerated/WeightedOutcomeRandomSource.js";
import {PreGeneratedRoundResultProjector} from "../pregenerated/PreGeneratedRoundResultProjector.js";
import {ReplayRecorder} from "../replay/ReplayRecorder.js";
import type {PreGeneratedReplayRecording} from "../replay/ReplayRecording.js";
import {OutcomeLibraryFolderOutcomeSource} from "../weightedoutcome/folder/OutcomeLibraryFolderOutcomeSource.js";
import {OutcomeLibraryFolderReader} from "../weightedoutcome/folder/OutcomeLibraryFolderReader.js";
import type {PokieProject} from "../project/PokieProject.js";
import {sampleOutcomeSourceProject, OutcomeSourceSampleResult} from "../project/sampleOutcomeSourceProject.js";
import type {PokieDevServerAddress} from "./PokieDevServerAddress.js";
import type {PokieDevServerHandling} from "./PokieDevServerHandling.js";
import type {PokieDevServerOptions} from "./PokieDevServerOptions.js";
import {InMemoryIdempotencyRepository} from "./idempotency/InMemoryIdempotencyRepository.js";
import {InMemoryPreGeneratedSessionRepository} from "./pregenerated/InMemoryPreGeneratedSessionRepository.js";
import {InMemoryPreGeneratedRoundRecorder} from "./pregenerated/InMemoryPreGeneratedRoundRecorder.js";
import type {PreGeneratedRoundRecord} from "./pregenerated/PreGeneratedRoundRecord.js";
import type {PreGeneratedRoundRecording} from "./pregenerated/PreGeneratedRoundRecording.js";
import type {PreGeneratedSessionRepository} from "./pregenerated/PreGeneratedSessionRepository.js";
import {PreGeneratedSpinCommandHandler} from "./pregenerated/PreGeneratedSpinCommandHandler.js";
import type {PreGeneratedSpinCommandResult} from "./pregenerated/PreGeneratedSpinCommandResult.js";
import {buildSessionCapturePolicy, type SessionCapturePolicy} from "./session/SessionCapturePolicy.js";
import {InMemoryWallet} from "./wallet/InMemoryWallet.js";
import {isTransactionalWalletPort} from "./wallet/isTransactionalWalletPort.js";
import {TransactionalWalletAdapter} from "./wallet/TransactionalWalletAdapter.js";
import type {TransactionalWalletPort} from "./wallet/TransactionalWalletPort.js";
import {WalletInsufficientFundsError} from "./wallet/WalletInsufficientFundsError.js";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 3000;
const DEFAULT_INITIAL_BALANCE = 1000;
const MAX_REQUEST_BODY_BYTES = 1024 * 1024;

class RequestBodyTooLargeError extends Error {
    constructor() {
        super(`Request body exceeds the ${MAX_REQUEST_BODY_BYTES}-byte limit.`);
        this.name = "RequestBodyTooLargeError";
    }
}

type SampleFn = (project: PokieProject, modeName: string, randomSource: WeightedOutcomeRandomSource) => Promise<OutcomeSourceSampleResult>;
type GameSummary = {id: string; name: string; version: string};
type SpinRequest = {requestId?: string; bet?: number; mode?: string};
type PublicReplayIdentity = PreGeneratedRoundReplayDescriptor;

// A native Outcome Library is a complete source of rounds, but it is not a loadable PokieGame. This
// server therefore implements the same Player-facing /sessions contract as PokieDevServer directly on
// PreGeneratedSpinCommandHandler and OutcomeLibraryFolderOutcomeSource. The latter reads the bundle's
// index and exact selected outcome record; it never invokes loadPokieGame or regenerates model math.
//
// /outcome-source/sample remains available as the explicitly stateless inspection endpoint. Normal
// Player traffic uses /sessions and /sessions/:id/spin, where the canonical pre-generated handler owns
// deterministic selection, wallet settlement, requestId idempotency, and the artifact's provenance.
export class OutcomeSourceDevServer implements PokieDevServerHandling {
    private readonly project: PokieProject;
    private readonly modeName: string;
    private readonly host: string;
    private readonly port: number;
    private readonly shutdownTimeoutMs: number;
    private readonly sample: SampleFn;
    private readonly reader = new OutcomeLibraryFolderReader();
    private readonly sessionRepository: PreGeneratedSessionRepository;
    private readonly wallet: TransactionalWalletPort;
    private readonly spinHandler: PreGeneratedSpinCommandHandler;
    private readonly projector = new PreGeneratedRoundResultProjector();
    private readonly replayRecorder: PreGeneratedReplayRecording = new ReplayRecorder();
    private readonly roundRecorder: PreGeneratedRoundRecording;
    private readonly capturePolicy: SessionCapturePolicy;
    private readonly roundRecordQueues = new Map<string, Promise<unknown>>();
    private readonly gameSummary: Promise<GameSummary>;
    private server: http.Server | undefined;

    constructor(
        project: PokieProject,
        modeName: string,
        options: PokieDevServerOptions = {},
        sample: SampleFn = sampleOutcomeSourceProject,
    ) {
        if (options.transactionalRoundStore !== undefined || options.externalRoundStore !== undefined || (options.settlementGuarantee !== undefined && options.settlementGuarantee !== "compensation")) throw new Error("Outcome-source rounds use the compensation path; transactionalRoundStore supports canonical game sessions only.");
        this.project = project;
        this.modeName = modeName;
        this.host = options.host ?? DEFAULT_HOST;
        this.port = options.port ?? DEFAULT_PORT;
        this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 5000;
        if (!Number.isFinite(this.shutdownTimeoutMs) || this.shutdownTimeoutMs < 0) throw new Error("shutdownTimeoutMs must be a finite number >= 0.");
        this.sample = sample;
        this.sessionRepository = options.preGeneratedSessionRepository ?? new InMemoryPreGeneratedSessionRepository();
        this.roundRecorder = options.preGeneratedRoundRecorder ?? new InMemoryPreGeneratedRoundRecorder();
        this.capturePolicy = buildSessionCapturePolicy(options.sessionCapturePolicyMode ?? "partial", options.captureDebugSessionData ?? true);
        const configuredWallet = options.wallet ?? new InMemoryWallet();
        this.wallet = isTransactionalWalletPort(configuredWallet) ? configuredWallet : new TransactionalWalletAdapter(configuredWallet);
        this.spinHandler = new PreGeneratedSpinCommandHandler(
            new OutcomeLibraryFolderOutcomeSource(project.rootPath, modeName),
            this.wallet,
            this.sessionRepository,
            options.preGeneratedIdempotencyRepository ?? new InMemoryIdempotencyRepository<PreGeneratedSpinCommandResult>(),
        );
        this.gameSummary = this.reader.readIndex(project.rootPath).then((manifest) => ({
            id: manifest.game.id,
            name: manifest.game.name,
            version: manifest.game.version,
        }));
    }

    public start(): Promise<PokieDevServerAddress> {
        return new Promise((resolve, reject) => {
            const server = http.createServer((req, res) => {
                this.handleRequest(req, res).catch((error) => {
                    this.sendJson(res, 500, {error: error instanceof Error ? error.message : String(error)});
                });
            });
            server.once("error", reject);
            server.listen(this.port, this.host, () => {
                const address = server.address();
                if (address === null || typeof address === "string") {
                    reject(new Error("Failed to determine the dev server's bound address."));
                    return;
                }
                this.server = server;
                resolve({host: this.host, port: address.port});
            });
        });
    }

    public stop(): Promise<void> {
        return new Promise((resolve, reject) => {
            const server = this.server;
            if (!server) {
                resolve();
                return;
            }
            this.server = undefined;
            let settled = false;
            const forceTimer = setTimeout(() => {
                if (!settled) server.closeAllConnections();
            }, this.shutdownTimeoutMs);
            forceTimer.unref();
            server.close((error) => {
                settled = true;
                clearTimeout(forceTimer);
                if (error) {
                    reject(error);
                    return;
                }
                resolve();
            });
        });
    }

    private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const method = req.method ?? "GET";
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");

        let url: URL;
        try {
            url = new URL(req.url ?? "/", "http://localhost");
        } catch {
            this.sendJson(res, 400, {error: "Malformed request URL."});
            return;
        }

        if (method === "OPTIONS") {
            res.writeHead(204);
            res.end();
            return;
        }

        if (method === "GET" && url.pathname === "/health") {
            this.sendJson(res, 200, {status: "ok"});
            return;
        }
        if (method === "GET" && url.pathname === "/game") {
            this.sendJson(res, 200, await this.gameSummary);
            return;
        }
        if (method === "GET" && url.pathname === "/outcome-source") {
            this.sendJson(res, 200, {type: this.project.type, modeName: this.modeName});
            return;
        }
        if (method === "POST" && url.pathname === "/outcome-source/sample") {
            await this.handleSample(req, res);
            return;
        }
        if (method === "POST" && url.pathname === "/sessions") {
            await this.handleCreateSession(req, res);
            return;
        }

        let sessionId: string | undefined;
        let spinSessionId: string | undefined;
        try {
            sessionId = this.matchSessionRoute(url.pathname);
            spinSessionId = this.matchSpinRoute(url.pathname);
        } catch {
            this.sendJson(res, 400, {error: "Malformed URL encoding in request path."});
            return;
        }
        if (method === "GET" && sessionId !== undefined) {
            await this.handleGetSession(sessionId, res, this.isInternalDataRequested(url));
            return;
        }
        if (method === "POST" && spinSessionId !== undefined) {
            await this.handleSpin(spinSessionId, req, res, this.isInternalDataRequested(url));
            return;
        }

        this.sendJson(res, 404, {error: `Not found: ${method} ${url.pathname}`});
    }

    private async handleSample(req: IncomingMessage, res: ServerResponse): Promise<void> {
        let seed: string | undefined;
        try {
            seed = await this.readSeed(req);
        } catch (error) {
            this.sendBodyError(res, error);
            return;
        }

        // A seeded stateless sample is the first round of the same portable algorithm used by session
        // spins and `pokie replay`, so its returned provenance is directly reusable rather than a
        // superficially similar seeded-stream draw.
        const randomSource =
            seed !== undefined ? new SeededWeightedOutcomeRandomSource(deriveDeterministicSeed(seed, 1)) : new SecureWeightedOutcomeRandomSource();
        const result = await this.sample(this.project, this.modeName, randomSource);
        if (!result.supported || seed === undefined) {
            this.sendJson(res, 200, result);
            return;
        }
        const {selection} = result;
        this.sendJson(res, 200, {
            ...result,
            replay: {
                game: await this.gameSummary,
                libraryId: selection.libraryId,
                libraryHash: selection.libraryHash,
                modeName: this.modeName,
                selectionAlgorithm: "derived-round-seed-v1",
                seed,
                round: 1,
                outcomeId: selection.outcome.id,
                weight: selection.outcome.weight,
                totalWin: selection.outcome.record.totalWin,
                payoutMultiplier: selection.outcome.record.payoutMultiplier,
                stake: selection.outcome.record.stake,
                screen: selection.outcome.record.screen.map((row) => [...row]),
                artifact: selection.outcome.record,
                timestamp: Date.now(),
                durationMs: 0,
            },
        });
    }

    private async handleCreateSession(req: IncomingMessage, res: ServerResponse): Promise<void> {
        let request: {seed?: string | number; initialBalance?: number};
        try {
            request = await this.readCreateSessionRequest(req);
        } catch (error) {
            this.sendBodyError(res, error);
            return;
        }

        // Capture the identity from this exact mode index at session creation. Every spin verifies it
        // against the same index/record read that selected its outcome, so a rebuilt bundle cannot
        // silently reinterpret an existing session.
        const index = await this.reader.readModeIndex(this.project.rootPath, this.modeName);
        const sessionId = crypto.randomUUID();
        await this.sessionRepository.save(sessionId, {
            libraryId: index.libraryId,
            libraryHash: index.libraryHash,
            seed: request.seed === undefined ? crypto.randomUUID() : String(request.seed),
            roundsPlayed: 0,
        });
        await this.wallet.setBalance(sessionId, request.initialBalance ?? DEFAULT_INITIAL_BALANCE);
        this.sendJson(res, 201, {sessionId, game: await this.gameSummary, credits: await this.wallet.getBalance(sessionId)});
    }

    private async handleGetSession(sessionId: string, res: ServerResponse, includeInternal: boolean): Promise<void> {
        const state = await this.sessionRepository.load(sessionId);
        if (state === undefined) {
            this.sendJson(res, 404, {error: `Unknown sessionId "${sessionId}".`});
            return;
        }

        const recorded = await this.roundRecorder.loadLatest(sessionId);
        const response = recorded === undefined
            ? {sessionId, game: await this.gameSummary, credits: await this.wallet.getBalance(sessionId)}
            : await this.buildRoundResponse(recorded);
        if (includeInternal) {
            response.internal = recorded === undefined ? {session: state} : this.projectInternalRound(recorded);
        }
        this.sendJson(res, 200, response);
    }

    private async handleSpin(sessionId: string, req: IncomingMessage, res: ServerResponse, includeInternal: boolean): Promise<void> {
        let request: SpinRequest;
        try {
            request = await this.readSpinRequest(req);
            if (request.bet !== undefined) {
                throw new Error('"bet" is not supported for a pre-generated outcome-library session; each selected artifact carries its canonical stake.');
            }
            if (request.mode !== undefined && request.mode !== this.modeName) {
                throw new Error(`"mode" must be "${this.modeName}" for this outcome-library server.`);
            }
        } catch (error) {
            this.sendBodyError(res, error);
            return;
        }

        let result: PreGeneratedSpinCommandResult;
        try {
            result = await this.spinHandler.handle(sessionId, request.requestId);
        } catch (error) {
            if (error instanceof WalletInsufficientFundsError) {
                this.sendJson(res, 400, {error: error.message});
                return;
            }
            throw error;
        }
        if (result.status === "not-found") {
            this.sendJson(res, 404, {error: `Unknown sessionId "${sessionId}".`});
            return;
        }
        if (result.status === "conflict") {
            this.sendJson(res, 409, {error: result.reason});
            return;
        }

        const state = await this.sessionRepository.load(sessionId);
        // A cached requestId result was already settled and recorded during its original request. Its
        // stable roundId is the recorder's idempotency key, so look it up before recording every result;
        // a missing record is the only recovery case where it is safe and necessary to restore that
        // canonical record from the idempotency result.
        const recorded = await this.loadOrRecordRound(result, state?.seed);
        const response = await this.buildRoundResponse(recorded);
        if (includeInternal) {
            // A spin response may expose the round it has just served when explicitly requested; this
            // remains transport-only and does not change the configured persisted capture. In particular,
            // production's partial recorder does not retain this artifact for a later GET /sessions call.
            response.internal = {
                capturePolicy: recorded.capturePolicy,
                replay: recorded.replay,
                ...this.projector.projectInternal(result.result),
            };
        }
        this.sendJson(res, 200, response);
    }

    private async createRoundRecord(result: Extract<PreGeneratedSpinCommandResult, {status: "played"}>, seed: string | undefined): Promise<PreGeneratedRoundRecord> {
        if (seed === undefined) {
            // A successful handler result can only exist for a session it loaded, and that session must
            // include its selection seed. Keep this invariant explicit rather than fabricating replay data.
            throw new Error(`Cannot record outcome-library round "${result.result.runtime.roundId}" without its session seed.`);
        }

        const publicView = this.projector.projectPublic(result.result);
        const replay = {
            game: await this.gameSummary,
            libraryId: result.result.selection.libraryId,
            libraryHash: result.result.selection.libraryHash,
            modeName: this.modeName,
            selectionAlgorithm: "derived-round-seed-v1" as const,
            seed,
            round: result.round,
            outcomeId: result.result.selection.outcomeId,
            weight: result.result.selection.weight,
            totalWin: result.result.artifact.totalWin,
            payoutMultiplier: result.result.artifact.payoutMultiplier,
            stake: result.result.artifact.stake,
            screen: result.result.artifact.screen.map((row) => [...row]),
            artifact: result.result.artifact,
            timestamp: Date.now(),
            durationMs: 0,
        };
        return {
            sessionId: result.sessionId,
            roundId: result.result.runtime.roundId,
            round: result.round,
            publicView,
            stake: result.result.artifact.stake,
            replay,
            replayDescriptor: this.replayRecorder.recordPreGenerated({
                sessionId: result.sessionId,
                game: await this.gameSummary,
                replay,
                totalBet: result.result.artifact.stake,
                credits: result.result.runtime.balanceAfter,
                screen: result.result.artifact.screen.map((row) => [...row]),
            }),
            capturePolicy: this.capturePolicy,
            ...(this.capturePolicy.mode === "full" ? {internal: this.projector.projectInternal(result.result)} : {}),
        };
    }

    private loadOrRecordRound(result: Extract<PreGeneratedSpinCommandResult, {status: "played"}>, seed: string | undefined): Promise<PreGeneratedRoundRecord> {
        const key = JSON.stringify([result.sessionId, result.result.runtime.roundId]);
        const previous = this.roundRecordQueues.get(key) ?? Promise.resolve();
        const recording = previous.then(async () => {
            const existing = await this.roundRecorder.load(result.sessionId, result.result.runtime.roundId);
            return existing ?? this.roundRecorder.record(await this.createRoundRecord(result, seed));
        });
        this.roundRecordQueues.set(
            key,
            recording.then(
                () => undefined,
                () => undefined,
            ),
        );
        return recording;
    }

    private async buildRoundResponse(record: PreGeneratedRoundRecord): Promise<Record<string, unknown> & {internal?: unknown}> {
        return {...record.publicView, game: await this.gameSummary, bet: record.stake, replay: this.publicReplayIdentity(record)};
    }

    private projectInternalRound(record: PreGeneratedRoundRecord): Record<string, unknown> {
        return {
            capturePolicy: record.capturePolicy,
            replay: record.replay,
            replayDescriptor: record.replayDescriptor,
            ...(record.internal === undefined ? {} : record.internal),
        };
    }

    private publicReplayIdentity(record: PreGeneratedRoundRecord): PublicReplayIdentity {
        return record.replay;
    }

    private isInternalDataRequested(url: URL): boolean {
        const value = url.searchParams.get("debug");
        return value === "1" || value === "true";
    }

    private matchSessionRoute(pathname: string): string | undefined {
        const segments = pathname.split("/").filter((segment) => segment.length > 0);
        return segments.length === 2 && segments[0] === "sessions" ? decodeURIComponent(segments[1]) : undefined;
    }

    private matchSpinRoute(pathname: string): string | undefined {
        const segments = pathname.split("/").filter((segment) => segment.length > 0);
        return segments.length === 3 && segments[0] === "sessions" && segments[2] === "spin" ? decodeURIComponent(segments[1]) : undefined;
    }

    private async readSeed(req: IncomingMessage): Promise<string | undefined> {
        const parsed = this.requireJsonObject(await this.readJsonBody(req));
        if (parsed === undefined) {
            return undefined;
        }
        const {seed} = parsed;
        if (seed === undefined) {
            return undefined;
        }
        if (typeof seed !== "string") {
            throw new Error('"seed" must be a string.');
        }
        if (seed.trim().length === 0) {
            throw new Error('"seed" must be a non-empty string when given. Omit it for an unseeded best-effort sample.');
        }
        return seed;
    }

    private async readCreateSessionRequest(req: IncomingMessage): Promise<{seed?: string | number; initialBalance?: number}> {
        const parsed = this.requireJsonObject(await this.readJsonBody(req));
        if (parsed === undefined) {
            return {};
        }
        const {seed, initialBalance} = parsed;
        if (seed !== undefined && typeof seed !== "string" && typeof seed !== "number") {
            throw new Error('"seed" must be a string or number.');
        }
        if (typeof seed === "number" && !Number.isFinite(seed)) {
            throw new Error('"seed" must be a finite number.');
        }
        if (typeof seed === "string" && seed.trim().length === 0) {
            throw new Error('"seed" must be a non-empty string when given. Omit it to create a server-seeded session.');
        }
        if (initialBalance !== undefined && (typeof initialBalance !== "number" || !Number.isFinite(initialBalance) || initialBalance < 0)) {
            throw new Error('"initialBalance" must be a finite number >= 0.');
        }
        return {seed: seed as string | number | undefined, initialBalance: initialBalance as number | undefined};
    }

    private async readSpinRequest(req: IncomingMessage): Promise<SpinRequest> {
        const parsed = this.requireJsonObject(await this.readJsonBody(req));
        if (parsed === undefined) {
            return {};
        }
        const {requestId, bet, mode, expectedSessionVersion} = parsed;
        if (expectedSessionVersion !== undefined) {
            throw new Error('"expectedSessionVersion" is not supported for outcome-source sessions; omit it.');
        }
        if (requestId !== undefined && (typeof requestId !== "string" || requestId.trim().length === 0 || requestId.includes("\0"))) {
            throw new Error('"requestId" must be a non-empty string without NUL characters.');
        }
        if (bet !== undefined && typeof bet !== "number") {
            throw new Error('"bet" must be a number.');
        }
        if (mode !== undefined && typeof mode !== "string") {
            throw new Error('"mode" must be a string.');
        }
        return {requestId: requestId as string | undefined, bet: bet as number | undefined, mode: mode as string | undefined};
    }

    private requireJsonObject(parsed: unknown): Record<string, unknown> | undefined {
        if (parsed === undefined) return undefined;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            throw new Error("Request body must be a JSON object.");
        }
        return parsed as Record<string, unknown>;
    }

    private async readJsonBody(req: IncomingMessage): Promise<unknown | undefined> {
        const raw = await this.readBody(req);
        if (!raw) {
            return undefined;
        }
        try {
            return JSON.parse(raw);
        } catch {
            throw new Error("Request body is not valid JSON.");
        }
    }

    private readBody(req: IncomingMessage): Promise<string> {
        return new Promise((resolve, reject) => {
            const chunks: Buffer[] = [];
            let size = 0;
            let settled = false;
            const cleanup = (): void => {
                req.off("data", onData);
                req.off("end", onEnd);
                req.off("error", onError);
                req.off("aborted", onAborted);
            };
            const finish = (settle: () => void): void => {
                if (settled) return;
                settled = true;
                cleanup();
                settle();
            };
            const onData = (chunk: Buffer): void => {
                size += chunk.length;
                if (size > MAX_REQUEST_BODY_BYTES) {
                    req.resume();
                    finish(() => reject(new RequestBodyTooLargeError()));
                    return;
                }
                chunks.push(chunk);
            };
            const onEnd = (): void => finish(() => resolve(Buffer.concat(chunks).toString("utf-8")));
            const onError = (error: Error): void => finish(() => reject(error));
            const onAborted = (): void => finish(() => reject(new Error("Client disconnected while sending the request body.")));
            req.on("data", onData);
            req.once("end", onEnd);
            req.once("error", onError);
            req.once("aborted", onAborted);
        });
    }

    private sendBodyError(res: ServerResponse, error: unknown): void {
        const tooLarge = error instanceof RequestBodyTooLargeError;
        this.sendJson(res, tooLarge ? 413 : 400, {
            ...(tooLarge ? {code: "payload-too-large"} : {}),
            error: error instanceof Error ? error.message : String(error),
        });
    }

    private sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
        res.writeHead(statusCode, {"Content-Type": "application/json"});
        res.end(JSON.stringify(body));
    }
}
