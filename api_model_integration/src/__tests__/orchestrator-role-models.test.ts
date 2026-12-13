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
      { nativeCatalogId: 'custom-gpt-6-3-astra-abc', nativePickerAvailable: true },
      { nativeCatalogId: 'custom-deepseek-flash-def', nativePickerAvailable: true },
      { nativeCatalogId: 'custom-gpt-6-3-astra-abc', nativePickerAvailable: true },
      { nativeCatalogId: 'custom-not-pickerable', nativePickerAvailable: false },
      { nativeCatalogId: 'custom-no-flag' },
      { nativeCatalogId: 'MODEL_PLACEHOLDER_M42', nativePickerAvailable: true },
      {},
    ]);
    expect(ids).toEqual(['custom-gpt-6-3-astra-abc', 'custom-deepseek-flash-def']);
  });

  it('returns an empty list when no custom model has a native picker slot', () => {
    expect(
      collectRoleModelIds([
        { nativeCatalogId: 'MODEL_PLACEHOLDER_M42', nativePickerAvailable: true },
        { nativeCatalogId: 'custom-x', nativePickerAvailable: false },
      ]),
    ).toEqual([]);
  });
});
