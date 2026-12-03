import { describe, it, expect } from 'vitest';

vi.mock('@memberjunction/core', () => ({
  BaseEngine: class {
    protected async Load() {}
    static getInstance<T>(): T {
      return new (this as unknown as new () => T)();
    }
  },
  UserInfo: class {},
  IMetadataProvider: class {},
}));

vi.mock('@memberjunction/core-entities', () => ({
  MJTemplateCategoryEntity: class {},
  MJTemplateContentEntity: class { TemplateID = ''; },
  MJTemplateContentTypeEntity: class {},
  MJTemplateEntityExtended: class {
    ID = '';
    Name = '';
    Content: unknown[] = [];
    Params: unknown[] = [];
  },
  MJTemplateParamEntity: class { TemplateID = ''; },
}));

import { TemplateRenderResult } from '../types';
import { TemplateEngineBase } from '../TemplateEngineBase';

describe('Templates/base-types exports', () => {
  describe('TemplateRenderResult', () => {
    it('should allow creating a success result', () => {
      const result = new TemplateRenderResult();
      result.Success = true;
      result.Output = '<h1>Hello</h1>';
      expect(result.Success).toBe(true);
      expect(result.Output).toBe('<h1>Hello</h1>');
    });

    it('should allow creating a failure result with message', () => {
      const result = new TemplateRenderResult();
      result.Success = false;
      result.Output = '';
      result.Message = 'Template rendering failed';
      expect(result.Success).toBe(false);
      expect(result.Message).toBe('Template rendering failed');
    });
  });

  describe('TemplateEngineBase', () => {
    it('should be a class that can be instantiated', () => {
      const engine = new TemplateEngineBase();
      expect(engine).toBeDefined();
    });

    it('should have a FindTemplate method', () => {
      expect(typeof TemplateEngineBase.prototype.FindTemplate).toBe('function');
    });

    it('returns empty arrays and completes AdditionalLoading when _Metadata is not populated', async () => {
      const engine = new TemplateEngineBase();
      const rebuild = () => (engine as unknown as { AdditionalLoading: () => Promise<void> }).AdditionalLoading();

      await expect(rebuild()).resolves.toBeUndefined();
      expect(engine.Templates).toEqual([]);
      expect(engine.TemplateContentTypes).toEqual([]);
      expect(engine.TemplateCategories).toEqual([]);
      expect(engine.TemplateContents).toEqual([]);
      expect(engine.TemplateParams).toEqual([]);
      expect(engine.FindTemplate('any-name')).toBeUndefined();
    });

    it('declares the template entities on its dataset config so BaseEngine can check read access', async () => {
      const engine = new TemplateEngineBase();
      let capturedConfigs: Array<{ Type?: string; DatasetName?: string; Entities?: string[] }> = [];
      (engine as unknown as { Load: (configs: typeof capturedConfigs) => Promise<void> }).Load = async (configs) => {
        capturedConfigs = configs;
      };

      await engine.Config(false);

      expect(capturedConfigs).toHaveLength(1);
      expect(capturedConfigs[0].Type).toBe('dataset');
      expect(capturedConfigs[0].DatasetName).toBe('Template_Metadata');
      expect(capturedConfigs[0].Entities).toEqual([
        'MJ: Template Content Types',
        'MJ: Template Categories',
        'MJ: Templates',
        'MJ: Template Contents',
        'MJ: Template Params',
      ]);
    });
  });
});
