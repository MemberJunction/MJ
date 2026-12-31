import { describe, expect, it } from 'vitest';
import { CreateDocumentTemplatePlan } from '../generic/DocumentTemplatePlan.js';

describe('document source planning', () => {
  it('plans typed paths and relationship arguments in source order', () => {
    const plan = CreateDocumentTemplatePlan('${__Parent.Title}/${Relationship("Children", 3, "Summary")}');
    expect(plan.Slots.map(slot => slot.Expression)).toEqual([
      { Kind: 'Field', Path: ['__Parent', 'Title'] },
      { Kind: 'Function', Name: 'Relationship', Arguments: ['Children', '3', 'Summary'] },
    ]);
    expect(plan.Literals).toEqual(['', '/', '']);
    expect(plan.RenderSource).not.toContain('Relationship');
  });

  it('skips comments, raw blocks and quoted tag delimiters', () => {
    const text = '{# ${a} #}{% raw %}${b}{% endraw %}{{ "}} ${c}" }}${d}';
    expect(CreateDocumentTemplatePlan(text).Slots.map(slot => slot.Source)).toEqual(['d']);
  });

  it.each(['Parse()', 'toString()', 'constructor()', 'Relationship()', 'Relationship(Child,-1)', 'Relationship(A,1,B,C)'])(
    'refuses unsupported calls %s', expression => {
      expect(() => CreateDocumentTemplatePlan('${' + expression + '}')).toThrow();
    });
});
