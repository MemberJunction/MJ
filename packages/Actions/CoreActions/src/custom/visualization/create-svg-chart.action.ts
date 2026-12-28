import { RunActionParams } from "@memberjunction/actions-base";
import { BaseAction } from "@memberjunction/actions";
import { RegisterClass } from "@memberjunction/global";
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import { SVGActionResult, Branding } from './shared/svg-types';
import { SVGUtils } from './shared/svg-utils';
import { BuildEChartsOption, NormalizeChartData } from './shared/echarts-option-builder';

/**
 * Generates static SVG charts from structured data using Apache ECharts server-side SVG rendering.
 * Supports bar, line, pie, scatter, and area charts with automatic label/margin containment.
 */
@RegisterClass(BaseAction, "__CreateSVGChart")
export class CreateSVGChartAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<SVGActionResult> {
        try {
            const chartTypeParam = this.getParamValue(params, 'ChartType');
            if (!chartTypeParam) {
                return {
                    Success: false,
                    Message: "ChartType parameter is required (bar, line, pie, scatter, area)",
                    ResultCode: "MISSING_PARAMETERS"
                };
            }

            const chartType = this.ensureString(chartTypeParam, 'ChartType').toLowerCase();
            const validTypes = ['bar', 'line', 'pie', 'scatter', 'area'] as const;
            if (!validTypes.includes(chartType as (typeof validTypes)[number])) {
                return {
                    Success: false,
                    Message: `Invalid ChartType: ${chartType}. Valid types: ${validTypes.join(', ')}`,
                    ResultCode: "INVALID_CHART_TYPE"
                };
            }

            const dataParam = this.getParamValue(params, 'Data');
            if (!dataParam) {
                return {
                    Success: false,
                    Message: "Data parameter is required",
                    ResultCode: "MISSING_PARAMETERS"
                };
            }

            const rawData = this.parseJSON<Record<string, unknown>[]>(dataParam, 'Data');
            if (!Array.isArray(rawData) || rawData.length === 0) {
                return {
                    Success: false,
                    Message: "Data must be a non-empty JSON array",
                    ResultCode: "INVALID_DATA"
                };
            }

            const xFieldParam = this.getParamValue(params, 'XField');
            const yFieldParam = this.getParamValue(params, 'YField');
            const thetaFieldParam = this.getParamValue(params, 'ThetaField');
            const colorFieldParam = this.getParamValue(params, 'ColorField');
            const xField = xFieldParam ? this.ensureString(xFieldParam, 'XField').trim() : undefined;
            const yField = yFieldParam ? this.ensureString(yFieldParam, 'YField').trim() : undefined;
            const thetaField = thetaFieldParam ? this.ensureString(thetaFieldParam, 'ThetaField').trim() : undefined;
            const colorField = colorFieldParam ? this.ensureString(colorFieldParam, 'ColorField').trim() : undefined;
            const paletteName = this.ensureString(this.getParamValue(params, 'Palette') || 'mjDefault', 'Palette');

            const branding: Branding = {
                palette: { type: 'named', name: paletteName as 'mjDefault' | 'gray' | 'pastel' | 'highContrast' }
            };

            const data = NormalizeChartData(rawData, chartType, branding, xField, yField, thetaField, colorField);

            const parsedWidth = parseInt(this.ensureString(this.getParamValue(params, 'Width') || '800', 'Width'), 10);
            const parsedHeight = parseInt(this.ensureString(this.getParamValue(params, 'Height') || '600', 'Height'), 10);
            const width = Number.isFinite(parsedWidth) && parsedWidth > 0 ? parsedWidth : 800;
            const height = Number.isFinite(parsedHeight) && parsedHeight > 0 ? parsedHeight : 600;

            const title = this.ensureString(this.getParamValue(params, 'Title') || '', 'Title');
            const xAxisLabel = this.ensureString(this.getParamValue(params, 'XAxisLabel') || '', 'XAxisLabel');
            const yAxisLabel = this.ensureString(this.getParamValue(params, 'YAxisLabel') || '', 'YAxisLabel');
            const showGridParam = this.getParamValue(params, 'ShowGrid');
            const showGrid = showGridParam ? this.ensureString(showGridParam, 'ShowGrid').toLowerCase() === 'true' : false;

            const showLegendParam = this.getParamValue(params, 'ShowLegend');
            const showLegend = showLegendParam ? this.ensureString(showLegendParam, 'ShowLegend').toLowerCase() === 'true' : false;

            const option = BuildEChartsOption({
                ChartType: chartType as (typeof validTypes)[number],
                Data: data,
                Branding: branding,
                Title: title,
                XAxisLabel: xAxisLabel,
                YAxisLabel: yAxisLabel,
                ShowGrid: showGrid,
                ShowLegend: showLegend,
                Interactive: false,
            });

            const svg = this.renderEChartsSvg(option, width, height, title);

            return {
                Success: true,
                ResultCode: "SUCCESS",
                Message: svg,
                svg,
                width,
                height
            };
        } catch (error) {
            return {
                Success: false,
                Message: `Failed to generate chart: ${error instanceof Error ? error.message : String(error)}`,
                ResultCode: "CHART_GENERATION_FAILED"
            };
        }
    }

    /**
     * Renders an ECharts option to a sanitized static SVG string using ECharts SSR,
     * adding accessible `role="img"` and `<title>` metadata when a title is provided.
     */
    private renderEChartsSvg(option: EChartsOption, width: number, height: number, title: string): string {
        const chart = echarts.init(null, null, {
            renderer: 'svg',
            ssr: true,
            width,
            height,
        });
        try {
            chart.setOption(option);
            const rawSvg = chart.renderToSVGString();
            const accessibleSvg = this.addAccessibilityMetadata(rawSvg, title);
            return SVGUtils.SanitizeSVG(accessibleSvg);
        } finally {
            chart.dispose();
        }
    }

    private addAccessibilityMetadata(svgMarkup: string, title: string): string {
        const trimmedTitle = title.trim();
        const escapedTitle = trimmedTitle ? this.escapeXml(trimmedTitle) : '';
        return svgMarkup.replace(/<svg\b([^>]*)>/i, (_match, attrs: string) => {
            const hasRole = /\brole\s*=/i.test(attrs);
            const hasAriaLabel = /\baria-label\s*=/i.test(attrs);
            const roleAttr = hasRole ? '' : ' role="img"';
            const ariaAttr = escapedTitle && !hasAriaLabel ? ` aria-label="${escapedTitle}"` : '';
            const titleEl = escapedTitle ? `<title>${escapedTitle}</title>` : '';
            return `<svg${attrs}${roleAttr}${ariaAttr}>${titleEl}`;
        });
    }

    private escapeXml(value: string): string {
        return value
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    private parseJSON<T>(value: unknown, paramName: string): T {
        if (typeof value === 'object' && value !== null) {
            return value as T;
        }
        if (typeof value === 'string') {
            try {
                return JSON.parse(value) as T;
            } catch (error) {
                throw new Error(
                    `Parameter '${paramName}' contains invalid JSON: ${error instanceof Error ? error.message : String(error)}`
                );
            }
        }
        throw new Error(
            `Parameter '${paramName}' must be a JSON string or object. Received ${typeof value}.`
        );
    }

    private ensureString(value: unknown, paramName: string): string {
        if (typeof value === 'string') {
            return value;
        }
        if (typeof value === 'number' || typeof value === 'boolean') {
            return String(value);
        }
        if (value === null || value === undefined) {
            return '';
        }
        if (typeof value === 'object') {
            throw new Error(
                `Parameter '${paramName}' must be a string, not an object. Received: ${JSON.stringify(value).substring(0, 100)}`
            );
        }
        return String(value);
    }

    private getParamValue(params: RunActionParams, paramName: string): unknown {
        const param = params.Params.find((p) => p.Name.trim().toLowerCase() === paramName.toLowerCase());
        if (param?.Value && typeof param.Value === 'string') {
            return param.Value.trim() || null;
        }
        return param?.Value ?? null;
    }
}
