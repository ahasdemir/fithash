import { beforeEach } from 'vitest';
import { setLanguagePreference } from '../../src/i18n/core';

// Keep existing domain/service unit tests deterministic regardless of the host OS locale.
setLanguagePreference('tr');

beforeEach(() => {
  setLanguagePreference('tr');
});
