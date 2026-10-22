/**
 * Test-only preload (`node -r`): trust a throwaway licence key so MCP-level
 * tests can exercise Pro features without the real signing key. Production
 * never loads this file.
 */
'use strict';

const pem = process.env.BROWSERZAP_TEST_LICENSE_PUBLIC_KEY;
if (pem) require('../../bridge-server/entitlements.js').trustKeyForTests('test', pem);
