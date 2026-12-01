import {HtmlSimulationReportRenderer} from "./HtmlSimulationReportRenderer.js";
import {MarkdownSimulationReportRenderer} from "./MarkdownSimulationReportRenderer.js";
import type {SimulationReport, SimulationReportExactReference} from "./SimulationReport.js";
import type {SimulationReportSet} from "./SimulationReportSet.js";
import {isSimulationReportSet} from "./isSimulationReportSet.js";
import type {SimulationReportRendering} from "./SimulationReportRendering.js";

export type ReportDownloadFormat = "json" | "markdown" | "html";

export type SimulationReportDownload = {
    contentType: string;
    filename: string;
    body: string;
};

const EXTENSIONS: Record<ReportDownloadFormat, string> = {json: "json", markdown: "md", html: "html"};

const CONTENT_TYPES: Record<ReportDownloadFormat, string> = {
    json: "application/json; charset=utf-8",
    markdown: "text/markdown; charset=utf-8",
    html: "text/html; charset=utf-8",
};

const RENDERERS: Record<"markdown" | "html", SimulationReportRendering> = {
    markdown: new MarkdownSimulationReportRenderer(),
    html: new HtmlSimulationReportRenderer(),
};

export function isReportDownloadFormat(value: unknown): value is ReportDownloadFormat {
    return value === "json" || value === "markdown" || value === "html";
}

export function buildSimulationReportDownload(
    report: SimulationReport | SimulationReportSet,
    simulationId: string,
    format: ReportDownloadFormat,
    exactReference?: SimulationReportExactReference,
): SimulationReportDownload {
    const downloadable: SimulationReport | SimulationReportSet = exactReference !== undefined && !isSimulationReportSet(report)
        ? {...report, exactReference}
        : report;
    let body: string;
    if (format === "json") body = JSON.stringify(downloadable, null, 4);
    else if (isSimulationReportSet(downloadable)) body = RENDERERS[format].renderSet!(downloadable);
    else body = RENDERERS[format].render(downloadable);
    return {
        contentType: CONTENT_TYPES[format],
        filename: buildReportFilename(report.game.id, report.game.version, simulationId, EXTENSIONS[format]),
        body,
    };
}

function buildReportFilename(gameId: string, gameVersion: string, simulationId: string, extension: string): string {
    const sanitize = (value: string): string => value.replace(/[^a-zA-Z0-9._-]+/g, "-");
    return `${sanitize(gameId)}-${sanitize(gameVersion)}-${sanitize(simulationId)}.${extension}`;
}
