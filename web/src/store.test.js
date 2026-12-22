import test from 'node:test';
import assert from 'node:assert/strict';
import { sortFolders } from './store.js';

test('folders sort by name or newest creation date with a name fallback', () => {
  const folders = [
    { id: 'older', name: 'Alpha', created: '2025-01-01T00:00:00.000Z' },
    { id: 'newer', name: 'Beta', created: '2026-01-01T00:00:00.000Z' },
    { id: 'undated', name: 'Gamma' }
  ];

  assert.deepEqual(sortFolders(folders).map(folder => folder.id), ['older', 'newer', 'undated']);
  assert.deepEqual(sortFolders(folders, 'date').map(folder => folder.id), ['newer', 'older', 'undated']);
  assert.deepEqual(sortFolders(folders, 'date').map(folder => folder.name), ['Beta', 'Alpha', 'Gamma']);
});