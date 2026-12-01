import {PokieGameInfo} from "../gamepackage/PokieGameInfo.js";

export type ScaffoldResult = {
    projectRoot: string;
    info: PokieGameInfo;
    createdFiles: string[];
    updatedFiles: string[];
    skippedFiles: string[];
};
