import { describe, it, expect } from 'vitest';
import {
  filterIntegrationTools,
  integrationEnabled,
  toolIntegration,
  tools,
} from '../src/mcp/tools';

/**
 * INTEG-TIER-DOC (specs/integrations-tiering.md) — the MCP tool surface side
 * of REQ-INTEG-001: jira tool group exists only when the integration
 * is enabled via SPECSHIP_INTEGRATIONS (written by the install opt-in).
 */

describe('integration tool tiering (REQ-INTEG-001)', () => {
  it('A1: with no opt-in, no jira tool is exposed — core tools all survive', () => {
    const visible = filterIntegrationTools(tools, {});
    expect(visible.some((t) => t.name.startsWith('specship_jira_'))).toBe(false);
    expect(visible.some((t) => t.name.startsWith('designer_'))).toBe(false);
    // Every core tool survives the filter untouched.
    const core = tools.filter((t) => toolIntegration(t.name) === null);
    expect(visible).toHaveLength(core.length);
  });

  it('A2: the jira integration enables exactly its own group', () => {
    const jiraOnly = filterIntegrationTools(tools, { SPECSHIP_INTEGRATIONS: 'jira' });
    expect(jiraOnly.some((t) => t.name.startsWith('specship_jira_'))).toBe(true);
    // Everything but the Confluence group (CONFL-DOC), which has its own opt-in.
    expect(jiraOnly).toHaveLength(tools.filter((t) => !t.name.startsWith('specship_confluence_')).length);
    expect(filterIntegrationTools(tools, { SPECSHIP_INTEGRATIONS: 'jira,confluence' })).toHaveLength(tools.length);
    // REQ-LITE-004.A2: no designer tool ships at all.
    expect(tools.some((t) => t.name.startsWith('designer_'))).toBe(false);
  });

  it('integrationEnabled parses the env list tolerantly', () => {
    expect(integrationEnabled('jira', { SPECSHIP_INTEGRATIONS: 'other , JIRA' })).toBe(true);
    expect(integrationEnabled('jira', {})).toBe(false);
    expect(integrationEnabled('jira', { SPECSHIP_INTEGRATIONS: '' })).toBe(false);
  });

  it('toolIntegration classifies every shipped tool into exactly core/jira/confluence', () => {
    for (const t of tools) {
      const integ = toolIntegration(t.name);
      if (t.name.startsWith('specship_jira_')) expect(integ).toBe('jira');
      else if (t.name.startsWith('specship_confluence_')) expect(integ).toBe('confluence');
      else expect(integ).toBeNull();
    }
  });
});
