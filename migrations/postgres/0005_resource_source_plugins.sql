DELETE FROM app_setting WHERE key IN (
  'panSouEnabled',
  'panSouBaseUrl',
  'jyingEnabled',
  'jyingApiKey',
  'jyingApiKeyConfigured',
  'jyingApiKeyEncrypted'
);
