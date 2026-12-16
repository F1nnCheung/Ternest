function languageForLocale(locale) {
  return typeof locale === 'string' && /^zh(?:[-_.@]|$)/i.test(locale.trim()) ? 'zh-CN' : 'en';
}

function systemLanguage({ platform, env = {}, locale } = {}) {
  // POSIX message locale precedence applies to Linux, including C / POSIX.
  const messageLocale = platform === 'linux'
    ? [env.LC_ALL, env.LC_MESSAGES, env.LANG].find(value => typeof value === 'string' && value.trim())
    : undefined;
  return languageForLocale(messageLocale || locale);
}

module.exports = { languageForLocale, systemLanguage };
