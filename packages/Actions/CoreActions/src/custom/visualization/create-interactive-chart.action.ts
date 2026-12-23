import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import type { EChartsOption } from 'echarts';
import { Branding } from './shared/svg-types';
import { BuildEChartsOption, NormalizeChartData } from './shared/echarts-option-builder';

/**
 * Generates an interactive Apache ECharts specification JSON payload for client-side rendering
 * by `EChartsArtifactViewerPlugin` with native light/dark theming, hover tooltips, and responsive resizing.
 */
@RegisterClass(BaseAction, '__CreateInteractiveChart')
export class CreateInteractiveChartAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const optionParam = this.getParamValue(params, 'Option');
            const title = this.ensureString(this.getParamValue(params, 'Title') || '', 'Title');

            let option: EChartsOption;

            if (optionParam) {
                const parsed = this.parseJSON<EChartsOption>(optionParam, 'Option');
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !('series' in parsed)) {
                    return {
                        Success: false,
                        Message: "Option parameter must be a valid ECharts option object containing 'series'",
                        ResultCode: 'INVALID_OPTION',
                    };
                }
                option = {
                    backgroundColor: 'transparent',
                    animation: true,
                    tooltip: { trigger: 'axis', confine: true },
                    ...parsed,
                };
            } else {
                const chartTypeParam = this.getParamValue(params, 'ChartType');
                if (!chartTypeParam) {
                    return {
                        Success: false,
                        Message: 'ChartType parameter is required (bar, line, pie, scatter, area) when Option is not provided',
                        ResultCode: 'MISSING_PARAMETERS',
                    };
                }
                const chartType = this.ensureString(chartTypeParam, 'ChartType').toLowerCase();
                const validTypes = ['bar', 'line', 'pie', 'scatter', 'area'] as const;
                if (!validTypes.includes(chartType as (typeof validTypes)[number])) {
                    return {
                        Success: false,
                        Message: `Invalid ChartType: ${chartType}. Valid types: ${validTypes.join(', ')}`,
                        ResultCode: 'INVALID_CHART_TYPE',
                    };
                }

                const dataParam = this.getParamValue(params, 'Data');
                if (!dataParam) {
                    return {
                        Success: false,
                        Message: 'Data parameter is required when Option is not provided',
                        ResultCode: 'MISSING_PARAMETERS',
                    };
                }

                const rawData = this.parseJSON<Record<string, unknown>[]>(dataParam, 'Data');
                if (!Array.isArray(rawData) || rawData.length === 0) {
                    return {
                        Success: false,
                        Message: 'Data must be a non-empty JSON array',
                        ResultCode: 'INVALID_DATA',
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
                const xAxisLabel = this.ensureString(this.getParamValue(params, 'XAxisLabel') || '', 'XAxisLabel');
                const yAxisLabel = this.ensureString(this.getParamValue(params, 'YAxisLabel') || '', 'YAxisLabel');
                const showGridParam = this.getParamValue(params, 'ShowGrid');
                const showGrid = showGridParam ? this.ensureString(showGridParam, 'ShowGrid').toLowerCase() === 'true' : false;
                const showLegendParam = this.getParamValue(params, 'ShowLegend');
                const showLegend = showLegendParam ? this.ensureString(showLegendParam, 'ShowLegend').toLowerCase() === 'true' : false;

                const branding: Branding = {
                    palette: { type: 'named', name: paletteName as 'mjDefault' | 'gray' | 'pastel' | 'highContrast' },
                };

                const data = NormalizeChartData(rawData, chartType, branding, xField, yField, thetaField, colorField);
                option = BuildEChartsOption({
                    ChartType: chartType as (typeof validTypes)[number],
                    Data: data,
                    Branding: branding,
                    Title: title,
                    XAxisLabel: xAxisLabel,
                    YAxisLabel: yAxisLabel,
                    ShowGrid: showGrid,
                    ShowLegend: showLegend,
                    Interactive: true,
                });
            }

            const chartSpec = {
                engine: 'echarts' as const,
                ...(title ? { title } : {}),
                option,
            };

            const existingOut = params.Params.find((p) => p.Name.trim().toLowerCase() === 'chartspec');
            if (existingOut) {
                existingOut.Value = chartSpec;
            } else {
                params.Params.push({ Name: 'ChartSpec', Value: chartSpec, Type: 'Output' });
            }

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: JSON.stringify(chartSpec),
            };
        } catch (error) {
            return {
                Success: false,
                Message: `Failed to generate interactive chart spec: ${error instanceof Error ? error.message : String(error)}`,
                ResultCode: 'CHART_GENERATION_FAILED',
            };
        }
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
        throw new Error(`Parameter '${paramName}' must be a JSON string or object. Received ${typeof value}.`);
    }

    private ensureString(value: unknown, paramName: string): string {
        if (typeof value === 'string') return value;
        if (typeof value === 'number' || typeof value === 'boolean') return String(value);
        if (value === null || value === undefined) return '';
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
