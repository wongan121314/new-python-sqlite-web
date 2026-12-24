/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMultipartRequestBody,
  escapeDriveQueryValue,
  formatBytes,
  isJsonBackupFile,
} from './googleDrive';

test('formatBytes formats byte sizes consistently', () => {
  assert.equal(formatBytes(undefined), '—');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(1250541), '1.2 MB');
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2.00 GB');
});

test('escapeDriveQueryValue escapes backslashes and single quotes', () => {
  assert.equal(escapeDriveQueryValue("Bob's \\app"), "Bob\\'s \\\\app");
});

test('isJsonBackupFile detects JSON backup items by extension or mime type', () => {
  assert.equal(isJsonBackupFile({ name: 'fieldbase-backup.json', mimeType: 'text/plain' }), true);
  assert.equal(isJsonBackupFile({ name: 'snapshot', mimeType: 'application/json' }), true);
  assert.equal(isJsonBackupFile({ name: 'fieldbase-project.zip', mimeType: 'application/zip' }), false);
});

test('buildMultipartRequestBody wraps JSON metadata and content with boundary', async () => {
  const { body, contentTypeHeader } = buildMultipartRequestBody(
    { name: 'fieldbase-project.zip' },
    new Blob(['zipbytes'], { type: 'application/zip' }),
    'application/zip',
    'test_boundary'
  );
  assert.equal(contentTypeHeader, 'multipart/related; boundary=test_boundary');
  const text = await body.text();
  assert.ok(text.includes('--test_boundary\r\n'));
  assert.ok(text.includes('"name":"fieldbase-project.zip"'));
  assert.ok(text.includes('Content-Type: application/zip'));
  assert.ok(text.includes('zipbytes'));
  assert.ok(text.endsWith('\r\n--test_boundary--'));
});
