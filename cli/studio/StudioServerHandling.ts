import type {PokieDevServerAddress} from "@fromstan/pokie-core";

export interface StudioServerHandling {
    start(): Promise<PokieDevServerAddress>;

    stop(): Promise<void>;
}
