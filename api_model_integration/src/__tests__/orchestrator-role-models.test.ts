import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp') },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
}));

import { collectRoleModelIds } from '../customIpc';

describe('collectRoleModelIds', () => {
  it('returns only available custom catalog IDs and deduplicates them', () => {
    const ids = collectRoleModelIds([
      { name: 'models/astra', nativeCatalogId: 'custom-gpt-6-3-astra-abc', nativePickerAvailable: true, nativeRoles: ['orchestrator'] },
      { name: 'models/flash', nativeCatalogId: 'custom-deepseek-flash-def', nativePickerAvailable: true, nativeRoles: ['executor'] },
      { name: 'models/astra-2', nativeCatalogId: 'custom-gpt-6-3-astra-abc', nativePickerAvailable: true, nativeRoles: ['orchestrator', 'executor'] },
      { name: 'models/not-pickerable', nativeCatalogId: 'custom-not-pickerable', nativePickerAvailable: false, nativeRoles: ['orchestrator'] },
      { name: 'models/off', enabled: false, nativeCatalogId: 'custom-off', nativePickerAvailable: true, nativeRoles: ['executor'] },
      { name: 'models/no-flag', nativeCatalogId: 'custom-no-flag', nativeRoles: ['orchestrator'] },
      { name: 'models/not-opted-in', nativeCatalogId: 'custom-not-opted-in', nativePickerAvailable: true },
      { name: 'models/placeholder', nativeCatalogId: 'MODEL_PLACEHOLDER_M42', nativePickerAvailable: true, nativeRoles: ['orchestrator'] },
      {},
    ]);
    expect(ids).toEqual(['custom-gpt-6-3-astra-abc', 'custom-deepseek-flash-def']);
  });

  it('collapses thinking-level variants to the shared base ID the Hub matches against', () => {
    const ids = collectRoleModelIds(
      ['low', 'medium', 'high', 'xhigh', 'max'].map((level) => ({
        name: `models/hermes/demo/planner@${level}`,
        nativeCatalogId: `custom-hermes-demo-planner-abc-${level}`,
        nativePickerAvailable: true,
        nativeRoles: ['orchestrator', 'executor'],
      })),
    );
    expect(ids).toEqual(['custom-hermes-demo-planner-abc']);
  });

  it('returns an empty list when no custom model has a native picker slot', () => {
    expect(
      collectRoleModelIds([
        { name: 'models/placeholder', nativeCatalogId: 'MODEL_PLACEHOLDER_M42', nativePickerAvailable: true, nativeRoles: ['orchestrator'] },
        { name: 'models/x', nativeCatalogId: 'custom-x', nativePickerAvailable: false, nativeRoles: ['orchestrator'] },
        { name: 'models/y', nativeCatalogId: 'custom-y', nativePickerAvailable: true },
      ]),
    ).toEqual([]);
  });
});
