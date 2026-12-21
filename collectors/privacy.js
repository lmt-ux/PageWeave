(() => {
  // Shared by content scripts, the archive reader, and generated extensions.
  const app = globalThis.PageWeave ??= {};
  function redact(value) {
    return value
      .replace(/(\/correspond\/\d+\/)[^/\s"'<>?#]+/gi, '$1[redacted]')
      .replace(/(\/(?:tokens?|auth|session|secret|reset-password|verify|credentials?|access[-_]token|api[-_]key)\/)[^/\s"'<>?#]+/gi, '$1[redacted]')
      .replace(/(?:eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{6,})/g, '[redacted]')
      .replace(/\/(?:[a-f0-9]{48,}|[A-Za-z0-9_-]{64,})(?=[./\s"'<>?#]|$)/gi, '/[redacted]')
      .replace(/([?&](?:token|auth|key|secret|session|signature|access_token|api_key)=)[^&\s"'<>]*/gi, '$1[redacted]');
  }

  function scrub(value) {
    if (typeof value === 'string') return redact(value);
    if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) value[key] = scrub(value[key]);
    }
    return value;
  }
  app.privacy = { redact, scrub };
})();