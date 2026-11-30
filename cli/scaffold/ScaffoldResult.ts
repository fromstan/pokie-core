import {PokieGameInfo} from "@fromstan/pokie-core";

export type ScaffoldResult = {
    projectRoot: string;
    info: PokieGameInfo;
    createdFiles: string[];
    updatedFiles: string[];
    skippedFiles: string[];
};
